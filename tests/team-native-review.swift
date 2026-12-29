// Compile only in the isolated Team --check-sample build with -D TEAM_REVIEW_QA.
import AppKit
import PDFKit
import WebKit

@MainActor enum ReviewAcceptance {
    static func versions(_ view: WKWebView) async -> Bool {
        do {
            return try await view.callAsyncJavaScript("""
                const {createViewer} = await import(location.origin + '/viewer.js');
                const tabs = document.createElement('div'), body = document.createElement('div');
                document.body.append(tabs,body);
                try {
                  const test = createViewer({tabs,view:body});
                  const key = r => JSON.stringify(['isolated','T-9',r]);
                  test.switchScope(key(1),key(1),new Set([key(1)]));
                  const open = r => test.open({id:'ref'+r,title:'评审.md',revision:r,kind:'md',text:'# 版本 ' + r});
                  open(1);
                  test.switchScope(key(1),key(2),new Set([key(2)]));
                  if (test.current != null) return false;
                  open(2);
                  for (const r of [2,1,2]) {
                    if (!test.activate('ref'+r) || body.querySelector('h1')?.textContent !== '版本 '+r ||
                        body.querySelector('.viewer-title').textContent !== (r===1?'旧版 r1 · ':'')+'评审.md' ||
                        tabs.querySelectorAll('[role=tab][aria-selected=true]').length!==1) return false;
                  }
                  return tabs.querySelectorAll('[role=tab]').length === 2;
                } finally { tabs.remove(); body.remove(); }
                """, arguments: [:], in: nil, contentWorld: .page) as? Bool == true
        } catch {
            print("QA · document revision test failed: \(error.localizedDescription)")
            return false
        }
    }

    static func access(_ view: WKWebView) async -> Bool {
        print("QA · VoiceOver enabled=\(NSWorkspace.shared.isVoiceOverEnabled)")
        guard let window = view.window else { return false }
        let native = await Task.detached {
            let application = AXUIElementCreateApplication(getpid())
            func field(_ item: AXUIElement,_ key: String) -> CFTypeRef? {
                var value: CFTypeRef?
                _ = AXUIElementCopyAttributeValue(item,key as CFString,&value)
                return value
            }
            guard let windows = field(application,"AXWindows") as? [AXUIElement],
                  let main = windows.first else { return false }
            let keys = ["AXCloseButton", "AXMinimizeButton", "AXZoomButton"]
            let controls = keys.compactMap { key -> String? in
                guard let value = field(main,key), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
                return field(value as! AXUIElement,"AXSubrole") as? String
            }
            print("QA · native window controls=\(controls)")
            return controls.prefix(2) == ["AXCloseButton", "AXMinimizeButton"] &&
                ["AXZoomButton", "AXFullScreenButton"].contains(controls.last ?? "")
        }.value
        print("QA · native AX window controls=\(native), window=\(window.accessibilityRole()?.rawValue ?? "-")")
        let ok = try? await view.evaluateJavaScript("""
          (() => {
            const root=document.querySelector('#dock textarea[name=command]');
            const trigger=document.querySelector('#top [data-act=preferences]');
            if (!root?.getAttribute('aria-label') || !trigger?.getAttribute('aria-label')) return false;
            root.focus();
            if (root !== document.activeElement) return false;
            trigger.focus();
            trigger.click();
            const tab = document.querySelector('#cp-tab-project');
            if (!tab) return false;
            tab.focus();
            tab.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
            const selected = document.querySelector('.cp-dialog [role=tab][aria-selected=true]');
            const valid = selected?.id === 'cp-tab-appearance' && selected === document.activeElement &&
              document.getElementById(selected.getAttribute('aria-controls'))?.getAttribute('aria-labelledby')===selected.id &&
              !!document.querySelector('#cp-panel-appearance [role=switch][aria-label]');
            document.querySelector('.cp-close').click();
            return valid;
          })()
        """) as? Bool
        try? await Task.sleep(for: .milliseconds(250))
        let focused = try? await view.evaluateJavaScript("document.activeElement === document.querySelector('#top [data-act=preferences]')") as? Bool
        print("QA · keyboard: tab switch=\(ok == true), focus return=\(focused == true)")
        return native && window.accessibilityRole() == .window && ok == true && focused == true
    }

    static func capturePDF(_ view: WKWebView) async {
        _ = try? await view.evaluateJavaScript("""
          (() => {
            const create = URL.createObjectURL;
            URL.createObjectURL = function(blob) {
              const url = create.call(this,blob);
              if (blob.type === 'application/pdf') {
                window.qaPDF = {url,blob};
                URL.createObjectURL = create;
              }
              return url;
            };
          })()
        """)
    }

    static func pdf(_ view: WKWebView) async -> Bool {
        guard let source = Bundle.main.url(forResource: "review", withExtension: "pdf", subdirectory: "ui/team/examples"),
              let bytes = try? Data(contentsOf: source),
              let pdf = PDFDocument(data: bytes), pdf.pageCount == 2 else { return false }
        do {
            let matches = try await view.callAsyncJavaScript("""
                const frame = document.querySelector('.viewer-is-pdf iframe');
                if (!frame.src.startsWith('blob:') || !frame.title) return false;
                if (frame.src !== window.qaPDF?.url) return false;
                const bytes = new Uint8Array(await window.qaPDF.blob.arrayBuffer());
                delete window.qaPDF;
                const expected = atob(reference);
                return bytes.length===expected.length && bytes.every((value,i)=>value===expected.charCodeAt(i));
            """, arguments: ["reference":bytes.base64EncodedString()], in:nil, contentWorld:.page)
            guard matches as? Bool == true else { print("QA · PDF bytes differ"); return false }
        } catch { print("QA · PDF bytes unavailable: \(error.localizedDescription)"); return false }
        var last: Data?
        for index in 0..<pdf.pageCount {
            guard let page = pdf.page(at:index) else { return false }
            let bounds = page.bounds(for:.mediaBox)
            guard !bounds.isEmpty else { return false }
            let width = 640, height = Int(CGFloat(width) * bounds.height / bounds.width)
            guard let cg = CGContext(data:nil, width:width, height:height, bitsPerComponent:8,
                                     bytesPerRow:width, space:CGColorSpaceCreateDeviceGray(),
                                     bitmapInfo:CGImageAlphaInfo.none.rawValue) else { return false }
            cg.setFillColor(gray:1, alpha:1)
            cg.fill(CGRect(x:0,y:0,width:width,height:height))
            cg.scaleBy(x: CGFloat(width)/bounds.width,y: CGFloat(height)/bounds.height)
            page.draw(with:.mediaBox,to:cg)
            guard let bitmap = cg.makeImage(), let raw = cg.data else { return false }
            let pixels = Data(bytes:raw, count:width*height)
            let ink = pixels.filter { $0 < 210 }.count
            guard ink > width * height / 500, last != pixels else { return false }
            last = pixels
            let png = NSBitmapImageRep(cgImage:bitmap).representation(using:.png,properties:[:])
            let target = FileManager.default.temporaryDirectory.appendingPathComponent("TeamPDF-\(index+1)-\(UUID()).png")
            guard let png, (try? png.write(to:target,options:.withoutOverwriting)) != nil else { return false }
            print("QA · PDF page \(index+1), \(ink) ink pixels · \(target.path)")
        }
        return true
    }
}
