import Foundation
import Security
import SwiftUI
import VisionKit
import WebKit

private struct PairedMac: Codable {
    var endpoint: TeamEndpoint
    var device: String

    static func fresh(_ endpoint: TeamEndpoint) throws -> Self {
        var secret = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, secret.count, &secret) == errSecSuccess else {
            throw TeamLinkError.invalidGrant
        }
        return Self(endpoint: endpoint, device: TeamEndpoint.encode(Data(secret)))
    }

    static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "app.relaycomb") + ".team.mobile.v1",
        kSecAttrAccount as String: "current"
    ]
    static func load() -> Self? {
        var request = query
        request[kSecReturnData as String] = true
        var value: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &value) == errSecSuccess,
              let data = value as? Data, let mac = try? JSONDecoder().decode(Self.self, from: data),
              mac.endpoint.valid, TeamEndpoint.validToken(mac.device) else { return nil }
        return mac
    }
    static var isEmpty: Bool {
        SecItemCopyMatching(query as CFDictionary, nil) == errSecItemNotFound
    }

    func save() -> Bool {
        guard let data = try? JSONEncoder().encode(self) else { return false }
        let changes: [String: Any] = [kSecValueData as String: data,
                                     kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        let status = SecItemUpdate(Self.query as CFDictionary, changes as CFDictionary)
        if status != errSecItemNotFound { return status == errSecSuccess }
        return SecItemAdd(Self.query.merging(changes) { _, new in new } as CFDictionary, nil) == errSecSuccess
    }
    @MainActor static func forget() -> Bool {
        TeamPairingChange.commit({
            let result = SecItemDelete(query as CFDictionary)
            return result == errSecSuccess || result == errSecItemNotFound
        }, clearJournal: TeamJournalBridge.clear)
    }
}

@MainActor
private final class TeamJournalBridge: NSObject, WKScriptMessageHandlerWithReply {
    private static let io = DispatchQueue(label: "app.relaycomb.team.journal", qos: .utility)
    private let file: TeamJournalFile
    private let port: Int
    private let revoke: () -> Void

    static func clear() { io.async { TeamJournalFile.clear() } }

    init(_ mac: PairedMac, controller: WKUserContentController, revoke: @escaping () -> Void) {
        file = TeamJournalFile(endpoint: mac.endpoint, device: mac.device)
        port = mac.endpoint.project
        self.revoke = revoke
        super.init()
        controller.addScriptMessageHandler(self, contentWorld: .page, name: "teamJournal")
        let source = """
        if(location.origin === 'http://127.0.0.1:\(port)' && location.pathname === '/') {
          const request = value => window.webkit.messageHandlers.teamJournal.postMessage(value);
          window.relayTeamJournal = Object.freeze({
            read: () => request(null),
            write: text => request(text),
            revoke: () => request(false)
          });
        }
        """
        controller.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        let frame = message.frameInfo
        let origin = frame.securityOrigin
        guard frame.isMainFrame, origin.protocol == "http", origin.host == "127.0.0.1",
              origin.port == port, frame.request.url?.path == "/" else {
            replyHandler(nil, "Invalid origin")
            return
        }
        if let flag = message.body as? Bool, !flag {
            replyHandler(true, nil)
            revoke()
            return
        }
        let text = message.body as? String
        guard message.body is NSNull || (text?.utf8.count ?? Int.max) <= TeamJournalFile.limit else {
            replyHandler(nil, "Invalid snapshot")
            return
        }
        Self.io.async { [file] in
            do {
                if let text {
                    try file.write(text)
                    DispatchQueue.main.async { replyHandler(true, nil) }
                } else {
                    let value = try file.read()
                    DispatchQueue.main.async { replyHandler(value ?? (NSNull() as Any), nil) }
                }
            } catch {
                DispatchQueue.main.async { replyHandler(nil, "Journal unavailable") }
            }
        }
    }
}

@MainActor
private final class TeamClient: ObservableObject {
    @Published private(set) var saved: PairedMac?
    @Published private(set) var unreadable = false

    init() { refreshPairing() }

    func refreshPairing() {
        saved = PairedMac.load()
        unreadable = saved == nil && !PairedMac.isEmpty
        warning = ""
    }
    @Published var web: WKWebView?
    @Published var status = ""
    @Published var warning = ""
    @Published var connected = false
    @Published var busy = false
    @Published var pageFailed = false
    @Published var waitingForRetry = false
    private var tunnel: TeamTunnel?
    private var session: Task<Void, Never>?
    private var policy: TeamNavigation?
    private var bearer: String?
    private var foreground = true

    func pair(_ raw: String) {
        guard saved != nil || PairedMac.isEmpty else {
            unreadable = true
            warning = "暂时无法读取已有连接。请解锁设备并重新打开工作台。"
            return
        }
        guard let (endpoint, code) = TeamEndpoint.invitation(raw),
              let mac = try? PairedMac.fresh(endpoint) else {
            warning = "邀请无效，请扫描 Mac 工作台的移动设备二维码。"
            return
        }
        connect(mac, code: code)
    }

    func disconnect() {
        session?.cancel()
        session = nil
        pageFailed = false
        waitingForRetry = false
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "teamJournal", contentWorld: .page)
        web?.stopLoading()
        web?.navigationDelegate = nil
        web = nil
        bearer = nil
        policy = nil
        tunnel?.stop()
        tunnel = nil
        connected = false
        busy = false
        status = ""
        warning = ""
    }

    func reload() {
        guard let token = bearer, let origin = policy?.origin else { return }
        pageFailed = false
        web?.load(URLRequest(url: URL(string: origin.absoluteString + "#" + token)!))
    }

    func setActive(_ value: Bool) {
        foreground = value
        if value && connected {
            // The kernel may retain a stale TCP connection after suspension.
            tunnel?.probe()
        }
    }

    func forget() {
        disconnect()
        if unreadable, PairedMac.load() != nil {
            refreshPairing()
            warning = "已恢复读取连接。如需移除，请重新确认。"
            return
        }
        if PairedMac.forget() { saved = nil; unreadable = false }
        else { warning = "未能移除连接，请解锁设备后重试。" }
    }

    func connect(_ mac: PairedMac, code: String? = nil) {
        disconnect()
        let endpoint = mac.endpoint
        let link = TeamTunnel(endpoint)
        tunnel = link
        busy = true
        session = Task { [self] in
            var invitation = code
            var retry = 0
            while !Task.isCancelled {
                if !foreground {
                    try? await Task.sleep(for: .seconds(1))
                    continue
                }
                status = invitation != nil ? "请在 Mac 上允许连接" : retry > 0 ? "正在重新连接…" : "正在连接 Mac…"
                do {
                    let password = invitation.map { "pair:" + $0 + ":" + mac.device } ?? "resume:" + mac.device
                    let (token, connection) = try await link.connect(password: password, pairing: invitation != nil)
                    guard !Task.isCancelled else { return }
                    if invitation != nil {
                        invitation = nil
                        guard TeamPairingChange.commit(mac.save, clearJournal: TeamJournalBridge.clear) else {
                            warning = "新连接保存失败，未打开工作台。原有连接与草稿已保留，请解锁设备后重新扫码。"
                            break
                        }
                        saved = mac
                        unreadable = false
                    }
                    if web == nil || bearer != token {
                        let rules = try await OriginRules.make(for: endpoint.origin)
                        guard !Task.isCancelled else { return }
                        let config = WKWebViewConfiguration()
                        config.websiteDataStore = .nonPersistent()
                        config.userContentController.add(rules)
                        if saved?.device == mac.device {
                            _ = TeamJournalBridge(mac, controller: config.userContentController) { [weak self] in
                                guard let self, self.tunnel === link else { return }
                                self.forget()
                                self.warning = "Mac 授权已结束，请重新配对。"
                            }
                        }
                        let view = WKWebView(frame: .zero, configuration: config)
                        let delegate = TeamNavigation(origin: endpoint.origin)
                        delegate.loadFailed = { [weak self] in self?.pageFailed = true }
                        pageFailed = false
                        policy = delegate
                        view.navigationDelegate = delegate
                        view.allowsLinkPreview = false
                        view.scrollView.contentInsetAdjustmentBehavior = .never
                        view.load(URLRequest(url: URL(string: endpoint.origin.absoluteString + "#" + token)!))
                        web = view
                        bearer = token
                    }
                    retry = 0
                    connected = true
                    status = "已连接"
                    let monitor = Task {
                        while !Task.isCancelled {
                            do { try await Task.sleep(for: .seconds(20)) } catch { return }
                            if foreground { link.probe() }
                        }
                    }
                    defer { monitor.cancel() }
                    try await connection.closeFuture.get()
                    guard !Task.isCancelled else { return }
                    connected = false
                } catch {
                    guard !Task.isCancelled else { return }
                    if case TeamLinkError.pin = error {
                        warning = "主机身份已变化，已停止连接。请在 Mac 上重新配对。"
                        break
                    }
                    if case TeamLinkError.occupied = error {
                        warning = "本机端口被占用。请在 Mac 上重开托管后重新扫码。"
                        break
                    }
                    if invitation != nil {
                        warning = "配对未完成。请确认设备与 Mac 在同一网络，使用新邀请重试。"
                        break
                    }
                }
                retry += 1
                if retry > 6, web != nil {
                    // Retain the existing document (including edits) and its local origin.
                    status = "连接中断"
                    waitingForRetry = true
                    while waitingForRetry && !Task.isCancelled {
                        try? await Task.sleep(for: .milliseconds(500))
                    }
                    retry = 0
                    continue
                }
                if retry > 6 {
                    warning = "无法恢复连接。请确认 Mac 已唤醒，托管授权仍然有效。"
                    break
                }
                status = "连接中断，正在重试 · \(retry)/6"
                try? await Task.sleep(for: .seconds(min(15, 1 << (retry-1))))
            }
            if !Task.isCancelled {
                let reason = warning
                disconnect()
                warning = reason
            }
        }
    }
}

@MainActor private final class TeamNavigation: NSObject, WKNavigationDelegate {
    let origin: URL
    var loadFailed: (() -> Void)?

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { loadFailed?() }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { loadFailed?() }
    }
    init(origin: URL) { self.origin = origin }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, let frame = action.targetFrame else {
            decisionHandler(.cancel)
            return
        }
        let local = url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port &&
            url.user == nil && url.password == nil && url.path == "/" && url.query == nil
        let preview = !frame.isMainFrame && (url.scheme == "blob" || ["about:blank","about:srcdoc"].contains(url.absoluteString))
        decisionHandler(local || preview ? .allow : .cancel)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }
}

private struct TeamPage: UIViewRepresentable {
    let page: WKWebView
    func makeUIView(context: Context) -> WKWebView { page }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

struct TeamWorkspaceScreen: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @StateObject private var client = TeamClient()
    @State private var scanning = false
    @State private var forgetting = false
    @State private var input = ""
    @State private var scannedCode: String?
    @State private var pendingCode: String?
    @State private var replacing = false
    @State private var started = false

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if let web = client.web {
                    TeamPage(page: web).id(ObjectIdentifier(web))
                        .opacity(client.connected ? 1 : 0)
                        .allowsHitTesting(client.connected)
                        .accessibilityHidden(!client.connected)
                        .overlay {
                            if client.waitingForRetry {
                                Button("重新连接 Mac", systemImage: "arrow.clockwise") { client.waitingForRetry = false }
                                    .buttonStyle(.borderedProminent)
                            } else if !client.connected {
                                ProgressView(client.status).padding().background(.regularMaterial, in: .rect(cornerRadius: 16))
                            } else if client.pageFailed {
                                Button("重新加载工作台", systemImage: "arrow.clockwise") {
                                    client.reload()
                                }.buttonStyle(.borderedProminent)
                            }
                        }
                } else if client.busy {
                    Spacer()
                    ProgressView(client.status)
                    Button("取消") { client.disconnect() }.padding()
                    Spacer()
                } else {
                    Form {
                        if let mac = client.saved {
                            Section("最近的主机") {
                                Button { client.connect(mac) } label: {
                                    Label("连接 \(mac.endpoint.host)", systemImage: "desktopcomputer")
                                }
                                Button("忘记此连接", role: .destructive) { forgetting = true }
                            }
                        } else if client.unreadable {
                            Section("暂时无法读取已有连接") {
                                Button("解锁后重试") { client.refreshPairing() }
                                Button("移除无法读取的连接", role: .destructive) { forgetting = true }
                            }
                        }
                        Section {
                            if DataScannerViewController.isSupported && DataScannerViewController.isAvailable {
                                Button("扫描 Mac 上的二维码", systemImage:"qrcode.viewfinder") { scanning = true }
                            }
                            SecureField("粘贴移动端邀请", text: $input)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                                .submitLabel(.join).onSubmit { submit() }
                            Button("连接",systemImage: "lock.shield") { submit() }.disabled(input.isEmpty)
                        } header: { Text("连接新工作台") } footer: {
                            Text("在同一局域网的 Mac 上打开项目并生成移动端邀请。任务在 Mac 上运行，关闭此窗口后仍会继续。草稿仅在此设备加密保存，移除连接后清除。")
                        }
                        if !client.warning.isEmpty { Text(client.warning).foregroundStyle(.orange) }
                    }
                }
            }
            .navigationTitle(client.web != nil ? "工作台 · \(client.status)" : "远程工作台")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(client.web == nil ? "返回" : "断开并返回") { client.disconnect(); dismiss() }
                }
                if client.web != nil {
                    ToolbarItem(placement: .primaryAction) {
                        Menu("连接选项",systemImage:"ellipsis.circle") {
                            Button("断开连接") { client.disconnect() }
                            Button("忘记此连接",role:.destructive) { forgetting = true }
                        }
                    }
                }
            }
            .sheet(isPresented: $scanning, onDismiss: {
                if let code = scannedCode {
                    scannedCode = nil
                    requestPair(code)
                }
            }) {
                NavigationStack {
                    InvitationScanner { code in
                        if code == nil { client.warning = "相机不可用，请粘贴移动端邀请。" }
                        scannedCode = code
                        scanning = false
                    }.navigationTitle("扫描工作台邀请")
                        .toolbar { Button("取消") { scanning = false } }
                }
            }
            .alert("替换已保存的连接？", isPresented: $replacing) {
                Button("取消", role: .cancel) { pendingCode = nil }
                Button("替换连接", role: .destructive) {
                    if let code = pendingCode { client.pair(code) }
                    pendingCode = nil
                }
            } message: {
                Text("连接到 \(pendingCode.flatMap { TeamEndpoint.invitation($0)?.0.host } ?? "新主机") 并保存成功后，将移除 \(client.saved?.endpoint.host ?? "原主机") 的旧连接并清除本机草稿和评审位置。Mac 上的任务继续运行。")
            }
            .alert("移除 \(client.saved?.endpoint.host ?? "主机") 的连接？", isPresented: $forgetting) {
                Button("取消", role: .cancel) {}
                Button("移除并清除草稿", role: .destructive) { client.forget() }
            } message: {
                Text("此设备上的草稿和评审位置将被清除，下次需要重新扫码。Mac 上的任务继续运行。")
            }
            .onChange(of: phase) { _, value in client.setActive(value == .active) }
            .overlay { if phase != .active { Color(uiColor: .systemBackground).ignoresSafeArea() } }
            .onAppear {
                if !started, let mac = client.saved { client.connect(mac) }
                started = true
            }
            .onDisappear { client.disconnect() }
        }.privacySensitive()
    }
    private func submit() { requestPair(input); input = "" }

    private func requestPair(_ raw: String) {
        if client.saved != nil, TeamEndpoint.invitation(raw) != nil {
            pendingCode = raw
            replacing = true
        } else {
            client.pair(raw)
        }
    }
}
