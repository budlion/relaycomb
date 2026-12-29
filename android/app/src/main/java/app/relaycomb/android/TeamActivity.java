package app.relaycomb.android;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.ComponentActivity;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.graphics.Insets;
import androidx.core.util.Consumer;
import androidx.window.java.layout.WindowInfoTrackerCallbackAdapter;
import androidx.window.layout.DisplayFeature;
import androidx.window.layout.FoldingFeature;
import androidx.window.layout.WindowInfoTracker;
import androidx.window.layout.WindowLayoutInfo;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/** A remote-only WebView. No monitor bridge, shell, files, account or local project access. */
public final class TeamActivity extends ComponentActivity {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicBoolean expired = new AtomicBoolean();
    private final ActivityResultLauncher<String> permission = registerForActivityResult(
            new ActivityResultContracts.RequestPermission(), ok -> {
                if (ok) scan();
                else picker("未获相机权限，可直接粘贴邀请。");
            });
    private final Runnable refresh = this::tick;
    private WindowInfoTrackerCallbackAdapter tracker;
    private FoldingFeature hinge;
    private float scale;
    private final Consumer<WindowLayoutInfo> folds = layout -> {
        hinge = null;
        for (DisplayFeature feature : layout.getDisplayFeatures()) {
            if (feature instanceof FoldingFeature f && (f.isSeparating()
                    || FoldingFeature.State.HALF_OPENED.equals(f.getState()))) {
                hinge = f;
                break;
            }
        }
        updateFold();
    };

    private void updateFold() {
        if (web == null || web.getWidth() == 0) return;
        FoldGeometry.Fold fold = null;
        if (hinge != null) {
            android.graphics.Rect rect = hinge.getBounds();
            int[] xy = new int[2];
            web.getLocationInWindow(xy);
            fold = FoldGeometry.compute(rect.left, rect.top, rect.right, rect.bottom,
                    FoldingFeature.Orientation.VERTICAL.equals(hinge.getOrientation()),
                    xy[0], xy[1], web.getWidth(), web.getHeight(),
                    scale > 0 ? scale : getResources().getDisplayMetrics().density);
        }
        web.evaluateJavascript(FoldGeometry.teamScript(fold), null);
    }

    @Override protected void onStart() {
        super.onStart();
        tracker.addWindowLayoutInfoListener(this, androidx.core.content.ContextCompat.getMainExecutor(this), folds);
    }
    @Override protected void onStop() {
        tracker.removeWindowLayoutInfoListener(folds);
        super.onStop();
    }

    private TeamVault vault;
    private TeamInvite ticket;
    private volatile TeamTunnel tunnel;
    private PairScanner scanner;
    private FrameLayout content;
    private WebView web;
    private TextView status;
    private Button action;
    private boolean foreground, busy;
    private int attempt, generation;
    private static final int ACCENT = 0xff00786b;

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }

    private Button button(String text, Runnable click) {
        Button b = new Button(this, null, android.R.attr.borderlessButtonStyle);
        b.setText(text);
        b.setTextColor(ACCENT);
        b.setMinHeight(dp(48));
        b.setOnClickListener(v -> click.run());
        return b;
    }

    private TextView label(String text, int size) {
        TextView v = new TextView(this);
        v.setText(text);
        v.setTextSize(size);
        v.setTextColor(0xff263a3d);
        return v;
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        tracker = new WindowInfoTrackerCallbackAdapter(WindowInfoTracker.getOrCreate(this));
        vault = new TeamVault(this);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.WHITE);
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, window) -> {
            Insets i = window.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
            v.setPadding(i.left,i.top,i.right,i.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        LinearLayout bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.addView(button("监控", this::finish));
        status = label("团队工作台", 14);
        status.setGravity(Gravity.CENTER);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        bar.addView(status,new LinearLayout.LayoutParams(0,-2,1));
        action = button("断开", () -> {
            if (ticket == null) return;
            TeamInvite active = ticket;
            android.app.AlertDialog.Builder dialog = new android.app.AlertDialog.Builder(this)
                    .setTitle("断开工作台？")
                    .setMessage("仅断开会保留已保存的连接和草稿。Mac 上的任务继续运行。")
                    .setNegativeButton("取消",null)
                    .setPositiveButton("断开",(d,w) -> picker(null));
            if (active.code == null) dialog.setNeutralButton("移除连接…",(d,w) -> confirmForget(active));
            dialog.show();
        });
        bar.addView(action);
        root.addView(bar);
        content = new FrameLayout(this);
        root.addView(content,new LinearLayout.LayoutParams(-1,0,1));
        setContentView(root);
        TeamInvite saved = vault.load();
        if (saved != null) start(saved);
        else picker(null);
    }

    private void clear() {
        generation++;
        main.removeCallbacks(refresh);
        busy = false;
        ticket = null;
        expired.set(false);
        if (scanner != null) scanner.close();
        scanner = null;
        content.removeAllViews();
        if (web != null) {
            web.stopLoading();
            web.destroy();
            web = null;
        }
        TeamTunnel old = tunnel;
        tunnel = null;
        if (old != null) new Thread(old::close, "TeamDisconnect").start();
    }

    private void confirmForget(TeamInvite saved) {
        new android.app.AlertDialog.Builder(this)
                .setTitle(saved == null ? "移除无法读取的连接？" : "移除 " + saved.host + " 的连接？")
                .setMessage("此设备上的草稿和评审位置将被清除，下次需要重新扫码。Mac 上的任务继续运行。")
                .setNegativeButton("取消", null)
                .setPositiveButton("移除并清除草稿", (d,w) ->
                        picker(vault.forget(saved) ? null : "未能移除连接，请检查设备存储并重试。")).show();
    }

    private void picker(String error) {
        clear();
        status.setText("团队工作台");
        action.setVisibility(View.INVISIBLE);
        ScrollView scroll = new ScrollView(this) {
            @Override protected void onMeasure(int w, int h) {
                int width = Math.min(dp(490), MeasureSpec.getSize(w));
                super.onMeasure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), h);
            }
        };
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        form.setPadding(dp(22),dp(18),dp(22),dp(18));
        TextView title = label("连接 Mac 工作台",22);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        form.addView(title);
        TextView help = label("连接同一局域网，在 Mac 项目中打开移动设备配对。代码和工具始终在主机上运行，草稿仅在本机加密保存。",15);
        help.setPadding(0,dp(10),0,dp(16));
        form.addView(help);
        if (error != null) {
            TextView warning=label(error,15);
            warning.setTextColor(0xff9c4100);
            form.addView(warning);
        }
        TeamInvite saved = vault.load();
        if (saved != null) {
            form.addView(button("重新连接 · " + saved.host, () -> start(saved)),-1,-2);
            form.addView(button("移除已保存的连接…", () -> confirmForget(saved)),-1,-2);
        } else if (vault.hasPairing()) {
            form.addView(label("暂时无法读取已有连接。请解锁设备后重试。",15));
            form.addView(button("重试", () -> picker(null)),-1,-2);
            form.addView(button("移除无法读取的连接…", () -> confirmForget(null)),-1,-2);
            scroll.addView(form);
            content.addView(scroll, new FrameLayout.LayoutParams(-1, -1, Gravity.CENTER_HORIZONTAL));
            return;
        }
        Button scan = button("扫描工作台二维码", () -> {
            if (checkSelfPermission(Manifest.permission.CAMERA)== PackageManager.PERMISSION_GRANTED) scan();
            else permission.launch(Manifest.permission.CAMERA);
        });
        scan.setBackgroundTintList(android.content.res.ColorStateList.valueOf(ACCENT));
        scan.setBackgroundResource(android.R.drawable.btn_default);
        scan.setTextColor(Color.WHITE);
        form.addView(scan,-1,-2);
        EditText input = new EditText(this);
        input.setHint("粘贴设备邀请");
        input.setSaveEnabled(false);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        input.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        input.setSingleLine(true);
        form.addView(input);
        form.addView(button("连接", () -> pair(input.getText().toString())),-1,-2);
        scroll.addView(form);
        content.addView(scroll, new FrameLayout.LayoutParams(-1, -1, Gravity.CENTER_HORIZONTAL));
    }

    private void scan() {
        clear();
        scanner = new PairScanner(this,true);
        content.addView(scanner);
        scanner.scanTeam(this::pair,(unused,error) -> picker(error));
    }

    private void pair(String raw) {
        TeamInvite invite = TeamInvite.parse(raw,true);
        if (invite == null) { picker("请使用 Mac 工作台上的移动设备邀请。"); return; }
        TeamInvite saved = vault.load();
        if (saved == null && vault.hasPairing()) { picker(null); return; }
        String impact = saved == null ? "" : "\n\n新连接保存成功后，将移除 " + saved.host
                + " 的旧连接并清除其本机草稿和评审位置。Mac 任务继续运行。";
        new android.app.AlertDialog.Builder(this).setTitle("连接 " + invite.host + "？")
                .setMessage("请只连接可信的 Mac。主机指纹 " + invite.pin.substring(0,12) + "…" + impact)
                .setNegativeButton("取消",(d,w) -> picker(null))
                .setOnCancelListener(d -> picker(null))
                .setPositiveButton(saved == null ? "连接" : "替换连接",(d,w) -> start(invite)).show();
    }

    private void start(TeamInvite next) {
        clear();
        action.setVisibility(View.VISIBLE);
        ticket = next;
        attempt = 0;
        tick();
    }

    private void tick() {
        if (!foreground || busy || ticket == null) return;
        main.removeCallbacks(refresh);
        if (expired.get()) {
            picker(vault.forget(ticket) ? "Mac 已撤销本次授权。请重新扫码。"
                    : "Mac 已撤销授权，但本机连接未能移除，请手动移除。");
            return;
        }
        if (tunnel != null && tunnel.connected()) {
            main.postDelayed(refresh,1500);
            return;
        }
        if (web != null) web.setVisibility(View.INVISIBLE);
        status.setText(ticket.code != null ? "请在 Mac 确认" : "正在重新连接…");
        busy = true;
        int serial = generation;
        TeamInvite next = ticket;
        TeamTunnel existing = tunnel;
        worker.execute(() -> {
            TeamTunnel channel = existing;
            try {
                if (channel == null) channel = new TeamTunnel(next.project);
                TeamTunnel session = channel;
                main.post(() -> { if (serial == generation) tunnel = session; else new Thread(session::close).start(); });
                String token = session.connect(next);
                main.post(() -> {
                    if (serial != generation) return;
                    if (next.code != null && !vault.save(next)) {
                        picker("新连接保存失败，未打开工作台。原有连接与草稿已保留，请检查设备存储后重新扫码。");
                        return;
                    }
                    ticket = TeamInvite.parse(next.saved(), false);
                    busy = false;
                    attempt = 0;
                    status.setText(R.string.team_connected);
                    if (web == null) open(token, serial);
                    else web.setVisibility(View.VISIBLE);
                    tick();
                });
            } catch (Exception failed) {
                main.post(() -> {
                    if (serial != generation) return;
                    busy = false;
                    if (failed instanceof TeamTunnel.Refused) {
                        picker(failed.getMessage());
                    } else if (next.code != null) {
                        picker("配对未完成，请检查同一局域网和 Mac 授权，重新扫码。");
                    } else {
                        int delay = Math.min(30,1 << Math.min(attempt++,5));
                        status.setText(getString(R.string.team_reconnecting, delay));
                        if (foreground) main.postDelayed(refresh,delay*1000L);
                    }
                });
            }
        });
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void open(String token, int serial) {
        String origin = "http://127.0.0.1:" + ticket.project;
        scale = 0;
        web = new WebView(this);
        web.setSaveEnabled(false);
        web.addOnLayoutChangeListener((v,l,t,r,b,ol,ot,or,ob) -> updateFold());
        WebSettings settings = web.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setDomStorageEnabled(false);
        settings.setJavaScriptEnabled(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.setWebViewClient(new WebViewClient(){
            @Override public void onPageFinished(WebView view,String url) { updateFold(); }
            @Override public void onScaleChanged(WebView view,float oldScale,float newScale) {
                scale = newScale;
                updateFold();
            }
            private boolean local(Uri uri) {
                return "http".equals(uri.getScheme()) && ("127.0.0.1:" + uri.getPort()).equals(uri.getEncodedAuthority())
                    && origin.equals("http://" + uri.getEncodedAuthority());
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (local(request.getUrl())) return null;
                return new WebResourceResponse("text/plain","utf-8",null);
            }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest req, WebResourceResponse response) {
                if (serial==generation && response.getStatusCode()==403 && "/state".equals(req.getUrl().getPath())) {
                    expired.set(true);
                    main.post(refresh);
                }
            }
        });
        if (!TeamJournal.install(web, origin, ticket, vault, worker,
                () -> serial == generation && !expired.get(),
                () -> { expired.set(true); main.post(refresh); })) {
            Toast.makeText(this, "更新 Android 系统 WebView 后可在本机保存草稿", Toast.LENGTH_LONG).show();
        }
        content.addView(web);
        web.loadUrl(origin + "/#" + token);
    }

    @Override protected void onResume() {
        super.onResume();
        foreground = true;
        if (web != null) web.onResume();
        tick();
    }
    @Override protected void onPause() {
        foreground = false;
        if (web != null) web.onPause();
        if (scanner != null) picker(null);
        super.onPause();
    }
    @Override protected void onDestroy() {
        clear();
        worker.shutdownNow();
        super.onDestroy();
    }
}
