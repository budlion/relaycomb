package app.relaycomb.android;

import android.webkit.WebView;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONObject;
import java.util.Collections;
import java.util.concurrent.Executor;
import java.util.function.BooleanSupplier;

/** No JavascriptInterface on the remote workbench. Only the top-level document
 * at the pinned loopback origin may ask for its own local encrypted snapshot. */
final class TeamJournal {
    static final int LIMIT = 256 * 1024;

    static boolean install(WebView view, String origin, TeamInvite grant, TeamVault vault,
                           Executor worker, BooleanSupplier valid, Runnable revoke) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return false;
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return false;
        var allowed = Collections.singleton(origin);
        WebViewCompat.addWebMessageListener(view, "teamJournal", allowed,
                (web, message, source, main, reply) -> {
                    if (!main || !valid.getAsBoolean() || !"http".equals(source.getScheme())
                            || !"127.0.0.1".equals(source.getHost()) || source.getPort() != grant.project) return;
                    String raw = message.getData();
                    if (raw == null || raw.length() > LIMIT * 2 + 128) return;
                    JSONObject input;
                    try { input = new JSONObject(raw); } catch (Exception malformed) { return; }
                    int id = input.optInt("id", -1);
                    String op = input.optString("op");
                    if (id < 0) return;
                    if ("revoke".equals(op)) {
                        revoke.run();
                        return;
                    }
                    worker.execute(() -> {
                        String result;
                        try {
                            JSONObject answer = new JSONObject().put("id",id);
                            if ("read".equals(op)) {
                                String text = vault.readJournal(grant);
                                answer.put("value", text == null ? JSONObject.NULL : text);
                            } else if ("write".equals(op)) {
                                vault.writeJournal(grant, input.getString("text"));
                                answer.put("value", true);
                            } else return;
                            result = answer.toString();
                        } catch (Exception error) {
                            result = "{\"id\":" + id + ",\"error\":true}";
                        }
                        String response = result;
                        web.post(() -> { if (valid.getAsBoolean()) reply.postMessage(response); });
                    });
                });
        WebViewCompat.addDocumentStartJavaScript(view, """
            (() => {
              if (window.top !== window || location.pathname !== '/') return;
              const bridge = window.teamJournal, pending = new Map();
              let seq = 0;
              bridge.onmessage = ({data}) => {
                const {id,value,error} = JSON.parse(data);
                pending.get(id)?.(value,error);
              };
              function send(op,text) {
                return new Promise((resolve,reject) => {
                  const id = ++seq;
                  const timer = setTimeout(() => pending.get(id)?.(null,true),6000);
                  pending.set(id,(value,error) => {
                    clearTimeout(timer);
                    pending.delete(id);
                    if (error) reject(Error('Journal unavailable')); else resolve(value);
                  });
                  bridge.postMessage(JSON.stringify({id,op,text}));
                });
              }
              window.relayTeamJournal = Object.freeze({
                read: () => send('read'),
                write: text => send('write',text),
                revoke: async () => bridge.postMessage(JSON.stringify({id:++seq,op:'revoke'}))
              });
            })();
            """, allowed);
        return true;
    }
}
