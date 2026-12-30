import SwiftUI
import WebKit
import CoreImage

private extension Color {
    static let teamAction = Color(red: 6/255, green: 110/255, blue: 99/255)
    static var teamJade: Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
                ? NSColor(srgbRed: 99/255, green: 227/255, blue: 200/255, alpha: 1)
                : NSColor(srgbRed: 6/255, green: 110/255, blue: 99/255, alpha: 1)
        })
    }
}

private let checkingSample = CommandLine.arguments.contains("--check-sample")

// Only these four opaque identifiers can cross the local page's restoration bridge.
private struct TeamViewState: Codable, Equatable {
    let id, tab, selected, person: String

    var valid: Bool {
        guard id.utf8.count <= 21, tab.utf8.count <= 8, selected.utf8.count <= 32, person.utf8.count <= 40,
              id.range(of: #"\AT-[0-9]{1,19}\z"#, options: .regularExpression) != nil,
              ["graph", "history", "recipe"].contains(tab) else { return false }
        func node(_ key: String) -> Bool {
            ["lead", "pm", "design", "approve", "tech", "handoff", "core", "ui", "integrate", "qa",
             "review", "release", "impact", "art", "change", "chat", "claude", "agy", "codex"].contains(key)
                || key.range(of: #"\Arole_[0-9a-f]{12}\z"#, options: .regularExpression) != nil
        }
        guard selected.isEmpty || node(selected) else { return false }
        if person.isEmpty { return true }
        let parts = person.components(separatedBy: ".")
        return parts.count == 2 && node(parts[0]) && ["claude", "agy", "codex"].contains(parts[1])
    }

    static func message(_ body: Any) -> Self? {
        guard let fields = body as? [String: String], fields.count == 4,
              let id = fields["id"], let tab = fields["tab"],
              let selected = fields["selected"], let person = fields["person"] else { return nil }
        let state = Self(id: id, tab: tab, selected: selected, person: person)
        return state.valid ? state : nil
    }
}

private struct SavedProject: Codable {
    let path, volume: String
    let inode: UInt64
    var view: TeamViewState?

    // Capture once when opened. A later save must never adopt a replacement directory.
    init?(_ root: URL, requireGit: Bool = true) {
        let fm = FileManager.default
        guard root.isFileURL, root.path == root.standardizedFileURL.resolvingSymlinksInPath().path,
              let attrs = try? fm.attributesOfItem(atPath: root.path),
              attrs[.type] as? FileAttributeType == .typeDirectory,
              let number = attrs[.systemFileNumber] as? NSNumber,
              let values = try? root.resourceValues(forKeys: [.volumeUUIDStringKey, .volumeIsLocalKey]),
              values.volumeIsLocal == true, let uuid = values.volumeUUIDString, !uuid.isEmpty,
              !requireGit || fm.fileExists(atPath: root.appendingPathComponent(".git").path) else { return nil }
        path = root.path
        volume = uuid
        inode = number.uint64Value
    }

    func matches(_ root: URL) -> Bool {
        guard let found = SavedProject(root) else { return false }
        return path == found.path && volume == found.volume && inode == found.inode
    }
}

private struct WorkspaceSnapshot: Codable {
    let version: Int
    let projects: [SavedProject]
    let current, lastVisited: String?
    var remoteIDs: [UUID]?
    var currentRemote: UUID?

    static var location: URL? {
        guard !checkingSample, let bundle = Bundle.main.bundleIdentifier else { return nil }
        return URL.applicationSupportDirectory.appending(component: bundle, directoryHint: .isDirectory)
            .appending(component: "workspace-v1.json")
    }

    static func read(_ file: URL) -> Self? {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: file.path),
              attrs[.type] as? FileAttributeType == .typeRegular,
              let size = attrs[.size] as? NSNumber, size.intValue <= 1_048_576,
              let data = try? Data(contentsOf: file),
              let value = try? JSONDecoder().decode(Self.self, from: data), value.version == 1 else { return nil }
        return value
    }

    func write(_ file: URL) throws {
        let fm = FileManager.default, folder = file.deletingLastPathComponent()
        try fm.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try JSONEncoder().encode(self).write(to: file, options: .atomic)
        try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }
}

private struct PortfolioMetrics: Codable, Equatable {
    let host: String
    let busy, limit, waiting, starts, completed, failed, duration: Int
    let estimate: Double?

    var valid: Bool {
        !host.isEmpty && host.utf8.count <= 256 && limit > 0 && busy <= limit &&
        [busy, limit, waiting, starts, completed, failed, duration].allSatisfy { (0...1_000_000_000_000).contains($0) }
    }
}

private struct PortfolioTotals {
    struct Pool {
        let host: String
        var busy, limit, waiting: Int
    }
    var pools: [Pool] = []
    var starts = 0, completed = 0, failed = 0, duration = 0, missing = 0
    var estimate: Double? = 0
    var finished: Int { completed + failed }
    var busy: Int { pools.reduce(0) { $0 + $1.busy } }
    var capacity: Int { pools.reduce(0) { $0 + $1.limit } }
    var waiting: Int { pools.reduce(0) { $0 + $1.waiting } }

    init(_ values: [PortfolioMetrics?]) {
        var indices = [String: Int]()
        for value in values {
            guard let v = value, v.valid else {
                missing += 1
                estimate = nil
                continue
            }
            // Polls may be a few seconds apart. Never add the same host's slots twice.
            if let i = indices[v.host] {
                pools[i].limit = min(pools[i].limit, v.limit)
                pools[i].busy = min(pools[i].limit, max(pools[i].busy, v.busy))
                pools[i].waiting = max(pools[i].waiting, v.waiting)
            } else {
                indices[v.host] = pools.count
                pools.append(Pool(host: v.host, busy: v.busy, limit: v.limit, waiting: v.waiting))
            }
            starts += v.starts
            completed += v.completed
            failed += v.failed
            duration += v.duration
            if let previous = estimate, let amount = v.estimate, amount >= 0, (previous + amount).isFinite {
                estimate = previous + amount
            } else {
                estimate = nil
            }
        }
    }

    static func check() -> Bool {
        func fixture(_ key: String, _ busy: Int, _ price: Double?) -> PortfolioMetrics {
            PortfolioMetrics(host: key, busy: busy, limit: 3, waiting: 1, starts: 4,
                             completed: 2, failed: 1, duration: 21, estimate: price)
        }
        let a = fixture("one", 1, 2), b = fixture("one", 2, 3), c = fixture("two", 1, nil)
        let local = PortfolioTotals([a, b]), all = PortfolioTotals([a, b, c, nil])
        let legacy = Data(#"{"running":1,"queued":0,"waiting":1,"total":2,"paused":0}"#.utf8)
        guard let old = try? JSONDecoder().decode(ProjectSummary.self, from: legacy) else { return false }
        return old.portfolio == nil && local.estimate == 5 && local.busy == 2 && local.waiting == 1 &&
            all.capacity == 6 && all.busy == 3 && all.waiting == 2 && all.missing == 1 &&
            all.starts == 12 && all.finished == 9 && all.duration == 63 && all.estimate == nil &&
            PortfolioTotals([c]).estimate == nil && PortfolioTotals([nil]).capacity == 0
    }
}

private struct ProjectSummary: Decodable, Equatable {
    var portfolio: PortfolioMetrics? = nil
    var dispatchBase, dispatchProject, dispatchCore, dispatchUI: String?
    var dispatchReady, dispatchSplit: Bool?

    func supportsDispatch(base: String) -> Bool {
        !base.isEmpty && dispatchBase == base && dispatchProject?.isEmpty == false && dispatchReady != nil
    }
    let running, queued, waiting, total, paused: Int
}

private enum SummaryState {
    case available(ProjectSummary), revoked, unavailable
}

private struct ShareRequest: Encodable {
    let op: String
    let allowRun: Bool?
    let mobile: Bool?
    let sharePool: Bool?

    let grantID: UUID?

    init(_ op: String, id: UUID? = nil, allowRun: Bool? = nil, mobile: Bool? = nil, sharePool: Bool? = nil) {
        self.sharePool = sharePool
        self.mobile = mobile
        self.op = op
        self.allowRun = allowRun
        grantID = id
    }
}

private struct HostedGrant: Identifiable {
    let id: UUID
    let number: Int
    let link: ProjectRelay
}

// Only the owning loopback process can receive this project's read request.
private final class SummaryReader: NSObject, URLSessionTaskDelegate {
    private let request: URLRequest
    private let client: URLSession
    private let transfers: URLSession
    private let port: Int

    init(port: Int, bearer: String) {
        self.port = port
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.connectionProxyDictionary = [:]
        config.timeoutIntervalForResource = 4
        client = URLSession(configuration: config)
        config.timeoutIntervalForResource = 15
        transfers = URLSession(configuration: config)
        var read = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/summary")!)
        read.setValue("Bearer " + bearer, forHTTPHeaderField: "Authorization")
        read.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request = read
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }

    func read() async -> SummaryState {
        guard let (data, response) = try? await client.data(for: request, delegate: self),
              let status = (response as? HTTPURLResponse)?.statusCode else { return .unavailable }
        if [401, 403, 410].contains(status) { return .revoked }
        guard status == 200, data.count < 4096,
              let summary = try? JSONDecoder().decode(ProjectSummary.self, from: data) else { return .unavailable }
        return .available(summary)
    }

    func callPlan() async -> CallPlan? {
        var preview = request
        preview.url = URL(string: "http://127.0.0.1:\(port)/call-preview")
        guard let (data, response) = try? await client.data(for: preview, delegate: self),
              (response as? HTTPURLResponse)?.statusCode == 200, data.count < 4 * 1024 * 1024 else { return nil }
        return try? JSONDecoder().decode(CallPlan.self, from: data)
    }

    // POST only to this session's existing loopback tunnel. Never copy auth to the page.
    private func post(_ data: Data, limit: Int = 4096, combine: Bool = false) async -> Data? {
        guard data.count <= (combine ? 2 * 1024 * 1024 : 65536) else { return nil }
        var command = request
        let origin = "http://127.0.0.1:\(port)"
        command.url = URL(string: origin + "/command")
        command.httpMethod = "POST"
        command.setValue(origin, forHTTPHeaderField: "Origin")
        command.setValue("application/json", forHTTPHeaderField: "Content-Type")
        command.httpBody = data
        guard let (body, response) = try? await transfers.data(for: command, delegate: self),
              (response as? HTTPURLResponse)?.statusCode == 200, body.count <= limit else { return nil }
        return body
    }

    func dispatch(_ payload: [String: String]) async -> [String: String]? {
        guard let data = try? JSONEncoder().encode(payload), let body = await post(data) else { return nil }
        return Self.receipt(body, status: payload["op"] == "delegateStatus" || payload["op"] == "coreStatus")
    }

    func delivery(key: String, project: String) async -> Data? {
        guard let data = try? JSONEncoder().encode(["op": "delegateDelivery", "key": key, "project": project]) else {
            return nil
        }
        return await post(data, limit: 1_500_000)
    }

    static func report(_ body: Data) -> [String: Any]? {
        let fields: Set<String> = ["id", "base", "rev", "seq", "docs", "patch", "files", "candidate", "check",
                                   "goalDigest", "requestDigest", "stamp"]
        guard body.count <= 1_500_000,
              let object = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
              Set(object.keys).isSubset(of: fields),
              let id = object["id"] as? String, id.wholeMatch(of: #/T-[1-9][0-9]{0,15}/#) != nil,
              let stamp = object["stamp"] as? String, !stamp.isEmpty,
              let base = object["base"] as? String, !base.isEmpty,
              object["rev"] is Int, object["seq"] is Int, object["docs"] is [String: String],
              object["files"] is [String: String], object["patch"] is String else { return nil }
        if let check = object["check"], !(check is NSNull) {
            guard let values = check as? [String: Any],
                  Set(values.keys).isSubset(of: ["status", "exitCode", "sourceSha256", "updated"]) else { return nil }
        }
        return object
    }

    func combine(key: String, project: String, report: Data) async -> [String: String]? {
        // Preserve the host's exact JSON key ordering for the stamped, freshly fetched report.
        guard var command = try? JSONEncoder().encode(["op": "coreCombine", "key": key, "project": project]),
              command.popLast() == 125 else { return nil }
        command.append(contentsOf: ",\"report\":".utf8)
        command.append(report)
        command.append(125)
        struct Receipt: Decodable { let id, candidate: String }
        guard let body = await post(command, combine: true),
              let result = try? JSONDecoder().decode(Receipt.self, from: body),
              result.id.wholeMatch(of: #/T-[1-9][0-9]{0,15}/#) != nil,
              result.candidate.wholeMatch(of: #/[a-f0-9]{64}/#) != nil else { return nil }
        return ["id": result.id, "candidate": result.candidate]
    }

    static func receipt(_ body: Data, status: Bool) -> [String: String]? {
        struct Receipt: Decodable { let id: String; let state, reason: String? }
        guard let receipt = try? JSONDecoder().decode(Receipt.self, from: body) else { return nil }
        let valid = receipt.id.wholeMatch(of: #/T-[1-9][0-9]{0,15}/#) != nil
        if !status { return valid ? ["id": receipt.id] : nil }
        guard let state = receipt.state, ["running", "done", "blocked", "review", "unknown"].contains(state),
              valid || (state == "unknown" && receipt.id.isEmpty) else { return nil }
        return ["id": receipt.id, "state": state, "reason": String((receipt.reason ?? "").prefix(180))]
    }

    // Only the local host can grant a separate, revocable invitation.
    func share(_ change: ShareRequest) async throws -> RelayInvite? {
        var command = request
        let origin = "http://127.0.0.1:\(port)"
        command.url = URL(string: origin + "/command")
        command.httpMethod = "POST"
        command.setValue(origin, forHTTPHeaderField: "Origin")
        command.setValue("application/json", forHTTPHeaderField: "Content-Type")
        command.httpBody = try JSONEncoder().encode(change)
        guard let (body, response) = try? await client.data(for: command, delegate: self),
              (response as? HTTPURLResponse)?.statusCode == 200, body.count < 4096 else { throw RelayFailure.grant }
        if ["shareStop", "shareDrop"].contains(change.op) { return nil }
        struct Grant: Decodable { let token: String }
        guard let grant = try? JSONDecoder().decode(Grant.self, from: body),
              request.value(forHTTPHeaderField: "Authorization") != "Bearer " + grant.token,
              let invite = RelayInvite(port: port, token: grant.token) else { throw RelayFailure.grant }
        return invite
    }

    func stop() {
        client.invalidateAndCancel()
        transfers.invalidateAndCancel()
    }
}

// One opt-in LAN listener for one device. Its SSH credentials and the project's
// revocable bearer never go in arguments, preferences, logs or the clipboard.
@MainActor private final class MobileLink {
    struct Event: Decodable {
        let event: String
        var qr, address, message: String?
    }

    enum Phase {
        case idle, starting, ready(String, Date), request(String, Date), authorizing, connected, disconnected, stopping
        var paired: Bool {
            switch self {
            case .connected, .disconnected: return true
            default: return false
            }
        }
    }

    private let process = Process()
    private let input = Pipe()
    private var events: Task<Void, Never>?

    func start(_ grant: RelayInvite, receive: @escaping (Event) -> Void) throws {
        guard let helper = Bundle.main.url(forAuxiliaryExecutable: "RelayTeamSSH") else { throw RelayFailure.connection }
        let output = Pipe()
        process.executableURL = helper
        process.environment = ["PATH": "/usr/bin:/bin"]
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        events = Task {
            do {
                for try await line in output.fileHandleForReading.bytes.lines {
                    guard !Task.isCancelled else { return }
                    guard line.utf8.count <= 2048 else { break }
                    let event = try JSONDecoder().decode(Event.self, from: Data(line.utf8))
                    receive(event)
                    if event.event == "error" { return }
                }
            } catch {}
            if !Task.isCancelled { receive(Event(event: "error")) }
        }
        try send(["port": grant.port, "token": grant.token])
    }

    func answer(_ allow: Bool) throws { try send(["approve": allow]) }

    private func send(_ payload: [String: Any]) throws {
        guard process.isRunning else { throw RelayFailure.connection }
        var bytes = try JSONSerialization.data(withJSONObject: payload)
        bytes.append(10)
        try input.fileHandleForWriting.write(contentsOf: bytes)
    }

    func stop() {
        events?.cancel()
        events = nil
        try? input.fileHandleForWriting.close()
        if process.isRunning { process.terminate() }
    }
}

// One process, private WebKit data store, read-only status request and execution consent per project.
@MainActor private final class Session: ObservableObject, Identifiable {
    let id = UUID()
    let project: URL?
    var savedProject: SavedProject?
    weak var workspace: TeamWorkspace?
    private(set) var restored = false
    let remoteName: String?
    var remote: Bool { remoteName != nil }
    var sample: Bool { project == nil && !remote }
    var name: String { remoteName ?? project?.lastPathComponent ?? "离线示例" }
    @Published private(set) var hosting = false
    @Published private(set) var sharedUntil: Date?
    @Published private(set) var sharedExecution = false
    @Published private(set) var relay: ProjectRelay?
    @Published private(set) var grants: [HostedGrant] = []
    @Published private(set) var mobilePhase = MobileLink.Phase.idle
    @Published private(set) var mobileError = ""
    private var mobile: MobileLink?
    var hasMobile: Bool { mobile != nil }
    private var grantNumber = 0
    private(set) var previousRoute: (kind: RelayKind, target: String)?
    @Published var relayNotice = ""
    private var invitationStamp: Int?
    @Published private(set) var browser: Workbench.Browser?
    @Published private(set) var error = ""
    @Published private(set) var callsEnabled = false
    @Published private(set) var summary: ProjectSummary?
    @Published private(set) var unavailable = false
    fileprivate private(set) var reader: SummaryReader?
    private var polling: Task<Void, Never>?
    private var missed = 0
    private var bookmark: RelayBookmark?
    private(set) var bookmarkID: UUID?
    private var reconnect: Task<Void, Never>?
    @Published private(set) var retryNumber = 0
    @Published private(set) var recoveringLinks = Set<ObjectIdentifier>()
    private var child: Process?
    private var parentPipe: Pipe?
    private let runner = DispatchQueue(label: "app.relaycomb.team.host", qos: .userInitiated)

    init(project: URL?, remoteName: String? = nil, restoring saved: SavedProject? = nil) {
        self.project = project
        self.remoteName = remoteName
        savedProject = saved ?? project.flatMap { SavedProject($0) }
        restored = saved != nil
    }

    func callPlan() async -> CallPlan? { await reader?.callPlan() }

    var sampleProcess: Process? { checkingSample ? child : nil }

    // The session owns the poller, not a transient list row or the selected tab.
    private func watch(_ endpoint: SummaryReader) {
        polling?.cancel()
        reader = endpoint
        missed = 0
        polling = Task { [weak self] in
            while !Task.isCancelled, self?.reader === endpoint {
                let state = await endpoint.read()
                guard !Task.isCancelled, self?.reader === endpoint else { return }
                self?.update(state)
                if let end = self?.sharedUntil, end <= Date(), self?.hosting == true {
                    await self?.stopHosting(expired: true)
                }
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    private func update(_ state: SummaryState) {
        if case .available(let value) = state {
            missed = 0
            if summary != value { summary = value }
            if unavailable { unavailable = false }
            return
        }
        if !unavailable { unavailable = true }
        guard remote else { return }
        missed += 1
        if case .revoked = state {
            disconnect("主机已撤销授权或邀请已过期。请向主机申请新邀请。")
        } else if missed >= 3 {
            reconnectRemote()
        }
    }

    private func disconnect(_ message: String) {
        forgetRemote()
        clearHost()
        error = message
    }

    static func checkMobilePairing() -> Bool {
        guard checkingSample else { return false }
        let sample = Session(project: nil)
        let link = MobileLink()
        sample.mobile = link
        sample.mobilePhase = .starting
        let code = "relaycomb-mobile:1:192.168.0.1:12345:23456:" +
            String(repeating: "a", count: 43) + ":" + String(repeating: "b", count: 43)
        sample.mobileEvent(.init(event: "ready", qr: code), link: link)
        guard case .ready(let actual, let end) = sample.mobilePhase, actual == code,
              end.timeIntervalSinceNow > 55, end.timeIntervalSinceNow <= 60,
              let image = MobilePairingSheet.qr(actual), image.width == image.height, image.width >= 160 else { return false }
        sample.mobileEvent(.init(event: "request", address: "192.168.0.2"), link: link)
        guard case .request("192.168.0.2", _) = sample.mobilePhase, !sample.sharedExecution else { return false }
        sample.mobilePhase = .authorizing
        sample.mobileEvent(.init(event: "connected"), link: link)
        guard case .connected = sample.mobilePhase else { return false }
        sample.mobileEvent(.init(event: "disconnected"), link: link)
        guard case .disconnected = sample.mobilePhase else { return false }
        sample.mobileEvent(.init(event: "connected"), link: link)
        guard case .connected = sample.mobilePhase else { return false }
        sample.stop()
        return !sample.hasMobile && !sample.hosting && !sample.mobilePhase.paired
    }

    static func checkRecovery() -> Bool {
        guard checkingSample else { return false }
        let now = Date()
        guard let invitation = RelayInvite(port: 4242, token: String(repeating:"z", count:43)) else { return false }
        let entry = RelayBookmark(.tls, target:"example.org:443", invite:invitation, now:now)
        guard let data = try? JSONEncoder().encode(entry),
              let restored = try? JSONDecoder().decode(RelayBookmark.self, from:data),
              restored.valid(at: now)?.1.value == invitation.value,
              restored.valid(at: entry.deadline) == nil,
              restored.valid(at: now.addingTimeInterval(-10)) == nil,
              RelayBookmark(.ssh, target:"bad host", invite: invitation).valid() == nil,
              RelayBookmark.delays.count == 6 else { return false }
        // Exercise the retry state machine without waiting for the first
        // delay. ProjectRelay.start refuses all --check-sample transports.
        let interrupted = Session(project: nil, remoteName: "恢复连接")
        interrupted.bookmark = restored
        for _ in 0..<3 { interrupted.update(.unavailable) }
        guard interrupted.retryNumber == 1, interrupted.reconnect != nil,
              interrupted.bookmark?.value == invitation.value, !interrupted.callsEnabled else { return false }
        interrupted.update(.revoked)
        guard interrupted.retryNumber == 0, interrupted.reconnect == nil, interrupted.bookmark == nil,
              interrupted.browser == nil, !interrupted.error.isEmpty else { return false }
        let demo = Session(project: nil, remoteName: "模拟远程")
        demo.update(.unavailable)
        demo.update(.unavailable)
        guard demo.error.isEmpty && demo.unavailable else { return false }
        demo.update(.available(ProjectSummary(running: 0, queued: 0, waiting: 0, total: 0, paused: 0)))
        demo.update(.unavailable)
        guard demo.error.isEmpty else { return false }
        demo.update(.revoked)
        let lost = Session(project: nil, remoteName: "模拟失联")
        for _ in 0..<3 { lost.update(.unavailable) }
        return !demo.error.isEmpty && !lost.error.isEmpty
    }

    private func clearHost() {
        reconnect?.cancel()
        reconnect = nil
        retryNumber = 0
        recoveringLinks.removeAll()
        polling?.cancel()
        polling = nil
        clearInvitation()
        mobile?.stop()
        mobile = nil
        mobilePhase = .idle
        mobileError = ""
        reader?.stop()
        reader = nil
        browser?.shutdown()
        browser = nil
        grants.forEach { $0.link.stop() }
        grants = []
        relay?.stop()
        relay = nil
        hosting = false
        sharedUntil = nil
        sharedExecution = false
        summary = nil
        unavailable = false
    }

    func hostMobile(allowRun: Bool) async {
        guard project != nil, !remote, !checkingSample, relay == nil, mobile == nil,
              let reader, child?.isRunning == true else { return }
        let link = MobileLink()
        mobile = link
        mobileError = ""
        mobilePhase = .starting
        let end = Date().addingTimeInterval(8 * 3600)
        do {
            guard let grant = try await reader.share(ShareRequest("shareStart", id: UUID(), allowRun: allowRun, mobile: true)),
                  mobile === link else { throw RelayFailure.grant }
            try link.start(grant) { [weak self, weak link] event in
                guard let self, let link, self.mobile === link else { return }
                self.mobileEvent(event, link: link)
            }
            hosting = true
            sharedExecution = allowRun
            sharedUntil = end
        } catch {
            guard mobile === link else { return }
            await stopMobile("无法启动移动连接，请检查本机服务及应用是否完整。")
        }
    }

    private func mobileEvent(_ event: MobileLink.Event, link: MobileLink) {
        let deadline = Date().addingTimeInterval(60)
        switch (mobilePhase, event.event) {
        case (.starting, "ready"):
            if let code = event.qr, code.hasPrefix("relaycomb-mobile:1:"), code.utf8.count <= 1024 {
                mobilePhase = .ready(code, deadline)
                return
            }
        case (.ready, "request"):
            clearInvitation()
            if let address = event.address, address.wholeMatch(of: #/[0-9.]{7,15}/#) != nil {
                mobilePhase = .request(address, deadline)
                return
            }
        case (.authorizing, "connected"), (.disconnected, "connected"), (.connected, "connected"):
            mobilePhase = .connected
            return
        case (.connected, "disconnected"):
            mobilePhase = .disconnected
            return
        case (.stopping, _): return
        default: break
        }
        let message: String
        switch event.message {
        case "network": message = "请连接可信局域网，在系统设置中允许本地网络访问，然后重试。"
        case "expired": message = "配对已超时，请重新生成二维码。"
        case "rejected": message = "未批准本次连接。"
        default: message = "移动连接已中断，请重新配对。"
        }
        Task {
            guard mobile === link else { return }
            await stopMobile(message)
        }
    }

    func answerMobile(_ allow: Bool) async {
        guard case .request(_, let end) = mobilePhase, let mobile else { return }
        guard end > Date() else { await stopMobile("配对已超时，请重新生成二维码。"); return }
        mobilePhase = .authorizing
        do { try mobile.answer(allow) }
        catch { await stopMobile("设备已断开，请重新配对。"); return }
        if !allow { await stopMobile(); return }
        // A device can lose connectivity between approval and SSH authentication.
        Task { [weak self, weak mobile] in
            try? await Task.sleep(for: .seconds(15))
            guard let self, let mobile, self.mobile === mobile, case .authorizing = self.mobilePhase else { return }
            await self.stopMobile("设备未完成连接，请确认双方网络并重新配对。")
        }
    }

    func stopMobile(_ message: String = "") async {
        guard let link = mobile, let reader else { return }
        if case .stopping = mobilePhase { return }
        if mobilePhase.paired && !message.isEmpty { relayNotice = message }
        mobilePhase = .stopping
        clearInvitation()
        link.stop()
        hosting = false
        sharedExecution = false
        sharedUntil = nil
        var reason = message
        do { _ = try await reader.share(ShareRequest("shareStop")) }
        catch {
            guard mobile === link else { return }
            do { _ = try await reader.share(ShareRequest("shareStop")) }
            catch { reason = "通道已关闭，但无法确认撤销结果。请关闭项目以终止本机授权。" }
        }
        guard mobile === link else { return }
        mobile = nil
        mobilePhase = .idle
        mobileError = reason
    }

    func host(_ tunnel: ProjectRelay, allowRun: Bool, sharePool: Bool = false) async throws -> RelayInvite {
        guard project != nil, !remote, !checkingSample, tunnel.hosting, relay == nil, mobile == nil,
              let reader, child?.isRunning == true else { throw RelayFailure.grant }
        relay = tunnel
        relayNotice = ""
        do {
            let expires = Date().addingTimeInterval(8 * 3600)
            let id = UUID()
            guard let invite = try await reader.share(ShareRequest("shareStart", id: id, allowRun: allowRun, sharePool: sharePool)),
                  relay === tunnel else { throw RelayFailure.grant }
            try await tunnel.start(invite)
            guard relay === tunnel else { tunnel.stop(); throw RelayFailure.grant }
            sharedExecution = allowRun
            sharedUntil = expires
            hosting = true
            grantNumber = 0
            recordGrant(id, tunnel, invite)
            return invite
        } catch {
            if relay === tunnel { await stopHosting() }
            throw error
        }
    }

    private func recordGrant(_ id: UUID, _ tunnel: ProjectRelay, _ invite: RelayInvite) {
        grantNumber += 1
        grants.append(HostedGrant(id: id, number: grantNumber, link: tunnel))
        monitorGrant(tunnel, invite)
    }

    private func monitorGrant(_ tunnel: ProjectRelay, _ invite: RelayInvite) {
        // The TLS relay closes both ends if a client quits. Recreate only
        // the same room. Never issue a new token or extend the hosting lease.
        tunnel.onDisconnect = { [weak self, weak tunnel] in
            guard let self, let tunnel else { return }
            let key = ObjectIdentifier(tunnel)
            guard self.recoveringLinks.insert(key).inserted else { return }
            Task { [weak self, weak tunnel] in
                for delay in RelayBookmark.delays {
                    try? await Task.sleep(for: .seconds(delay))
                    guard let self, let tunnel, self.hosting, let end = self.sharedUntil, end > Date(),
                          self.grants.contains(where: { $0.link === tunnel }) else { return }
                    do {
                        try await tunnel.start(invite)
                        guard self.hosting, end > Date(), self.grants.contains(where: { $0.link === tunnel })
                            else { tunnel.stop(); return }
                        self.recoveringLinks.remove(key)
                        self.monitorGrant(tunnel, invite)
                        return
                    } catch { continue }
                }
                guard let self, let tunnel, self.hosting,
                      let grant = self.grants.first(where: { $0.link === tunnel }) else { return }
                self.recoveringLinks.remove(key)
                if tunnel.kind == .ssh || self.grants.count == 1 {
                    await self.stopHosting(lost: true)
                } else {
                    await self.revoke(grant, disconnected: true)
                }
            }
        }
    }

    func reinvite() async throws -> RelayInvite {
        guard hosting, !remote, grants.count < 8, let relay, let reader,
              let end = sharedUntil, end > Date() else { throw RelayFailure.grant }
        // SSH already forwards this project port. TLS pairs are one-to-one,
        // so each extra invitation needs its own independent room.
        let link = relay.kind == .ssh ? relay : ProjectRelay(kind: .tls, target: relay.target, hosting: true)
        let id = UUID()
        do {
            guard let invite = try await reader.share(ShareRequest("shareAdd", id: id)),
                  hosting, sharedUntil == end, self.reader === reader else { throw RelayFailure.grant }
            if link !== relay { try await link.start(invite) }
            guard hosting, sharedUntil == end, end > Date(), self.reader === reader else { throw RelayFailure.grant }
            recordGrant(id, link, invite)
            return invite
        } catch {
            if link !== relay { link.stop() }
            _ = try? await reader.share(ShareRequest("shareDrop", id: id))
            throw error
        }
    }

    func revoke(_ grant: HostedGrant, disconnected: Bool = false) async {
        guard hosting, let reader, grants.contains(where: { $0.id == grant.id }) else { return }
        if grants.count == 1 { await stopHosting(lost: disconnected); return }
        clearInvitation()
        grants.removeAll { $0.id == grant.id }
        relay = grants.first?.link
        if !grants.contains(where: { $0.link === grant.link }) {
            recoveringLinks.remove(ObjectIdentifier(grant.link))
            grant.link.stop()
        }
        do {
            _ = try await reader.share(ShareRequest("shareDrop", id: grant.id))
            if disconnected && self.reader === reader && hosting {
                relayNotice = "邀请 #\(grant.number) 的中继断开。其他连接仍可用，可在托管菜单重新邀请。"
            }
        } catch {
            // If the host cannot confirm revocation, do not leave an old
            // bearer usable through a sibling's forwarded port.
            guard self.reader === reader, hosting else { return }
            await stopHosting()
            relayNotice = "未能核实撤销结果，已关闭托管通道。请检查本机服务后重新授权。"
        }
    }

    func stopHosting(lost: Bool = false, expired: Bool = false) async {
        if hasMobile {
            await stopMobile(expired ? "移动授权已到期，本机任务继续运行。" : "")
            return
        }
        guard !remote, let relay, let reader else { return }
        clearInvitation()
        grants.forEach { $0.link.stop() }
        grants = []
        relay.stop()
        recoveringLinks.removeAll()
        hosting = false
        sharedUntil = nil
        sharedExecution = false
        var notice = lost ? "中继断开，邀请已失效。本机任务仍在运行。" : ""
        if expired { notice = "8 小时授权已到期，托管已停止。本机任务继续运行，远程开发需重新托管并发出新邀请。" }
        do { _ = try await reader.share(ShareRequest("shareStop")) }
        catch {
            guard self.relay === relay else { return }
            do { _ = try await reader.share(ShareRequest("shareStop")) }
            catch { notice = "通道已关闭，但未能确认撤销邀请。请关闭此项目以终止本机授权。" }
        }
        guard self.relay === relay else { return }
        self.relay = nil
        relayNotice = notice
    }

    func copyInvitation(_ invite: RelayInvite) -> Bool {
        guard hosting, project != nil, let sharedUntil, sharedUntil > Date() else { return false }
        return copyConcealed(invite.value, seconds: 120)
    }

    func copyMobile() -> Bool {
        guard case .ready(let code, let end) = mobilePhase, end > Date() else { return false }
        return copyConcealed(code, seconds: end.timeIntervalSinceNow)
    }

    private func copyConcealed(_ value: String, seconds: TimeInterval) -> Bool {
        let board = NSPasteboard.general
        board.prepareForNewContents(with: .currentHostOnly)
        let item = NSPasteboardItem()
        item.setString(value, forType: .string)
        item.setData(Data(), forType: .init("org.nspasteboard.ConcealedType"))
        guard board.writeObjects([item]) else { return false }
        let stamp = board.changeCount
        invitationStamp = stamp
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
            if self?.invitationStamp == stamp { self?.clearInvitation() }
        }
        return true
    }

    private func clearInvitation() {
        guard let stamp = invitationStamp else { return }
        invitationStamp = nil
        let board = NSPasteboard.general
        if board.changeCount == stamp { board.clearContents() }
    }

    func join(_ tunnel: ProjectRelay, invite: RelayInvite, remember: Bool) async throws {
        guard remote, !tunnel.hosting, !checkingSample else { throw RelayFailure.invite }
        previousRoute = (tunnel.kind, tunnel.target)
        try await attach(tunnel, invite)
        let entry = RelayBookmark(tunnel.kind, target: tunnel.target, invite: invite)
        bookmark = entry
        if remember {
            bookmarkID = entry.save()
            if bookmarkID == nil { relayNotice = "钥匙串不可用。仅在本次打开期间自动重连。" }
        }
    }

    private enum JoinError: Error { case revoked }
    private func attach(_ tunnel: ProjectRelay, _ invite: RelayInvite) async throws {
        relay = tunnel
        try await tunnel.start(invite)
        guard relay === tunnel, !Task.isCancelled else { tunnel.stop(); throw RelayFailure.invite }
        let reader = SummaryReader(port: invite.port, bearer: invite.token)
        self.reader = reader
        let state = await reader.read()
        guard relay === tunnel, self.reader === reader, !Task.isCancelled, tunnel.isConnected else {
            throw RelayFailure.invite
        }
        if case .revoked = state { throw JoinError.revoked }
        guard case .available(let summary) = state,
              let url = URL(string: "http://127.0.0.1:\(invite.port)/#\(invite.token)") else {
            throw RelayFailure.invite
        }
        tunnel.onDisconnect = { [weak self] in self?.reconnectRemote() }
        self.summary = summary
        unavailable = false
        error = ""
        watch(reader)
        browser = Workbench.Browser(endpoint: url, port: invite.port)
    }

    func restoreRemote(_ entry: RelayBookmark, id: UUID) {
        guard remote, !checkingSample, let (kind, _) = entry.valid() else { return }
        bookmarkID = id
        bookmark = entry
        previousRoute = (kind, entry.target)
        reconnectRemote()
    }

    func forgetRemote() {
        bookmark = nil
        guard let id = bookmarkID else { return }
        bookmarkID = nil
        workspace?.save()
        RelayBookmark.forget(id)
    }

    private func reconnectRemote() {
        guard let entry = bookmark, entry.valid() != nil else {
            disconnect("连接已过期，请向主机申请新邀请。")
            return
        }
        guard reconnect == nil else { return }
        clearHost()
        unavailable = true
        retryNumber = 1
        reconnect = Task { [weak self] in
            for (index, delay) in RelayBookmark.delays.enumerated() {
                self?.retryNumber = index + 1
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                guard let self, !Task.isCancelled else { return }
                guard let (kind, invite) = entry.valid() else {
                    self.disconnect("连接已过期，请向主机申请新邀请。")
                    return
                }
                let channel = ProjectRelay(kind: kind, target: entry.target, hosting: false)
                do {
                    try await self.attach(channel, invite)
                    self.retryNumber = 0
                    self.reconnect = nil
                    return
                } catch {
                    guard !Task.isCancelled, self.relay === channel else { return }
                    self.reader?.stop()
                    self.reader = nil
                    channel.stop()
                    self.relay = nil
                    if error is JoinError {
                        self.disconnect("主机已撤销授权或邀请已过期。请向主机申请新邀请。")
                        return
                    }
                }
            }
            self?.disconnect("自动重连未成功。请检查网络及托管状态，使用有效邀请重新连接。")
        }
    }

    func stop() {
        callsEnabled = false
        clearHost()
        child = nil
        try? parentPipe?.fileHandleForWriting.close()
        parentPipe = nil
    }

    static var launchPath: String {
        "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:" +
            FileManager.default.homeDirectoryForCurrentUser.path + "/.local/bin"
    }
    static func tools(on path: String) -> [String] {
        [("claude", "Claude Code"), ("agy", "Antigravity"), ("codex", "Codex")].compactMap { binary, name in
            let found = path.split(separator: ":").contains { folder in
                let file = String(folder) + "/" + binary
                var dir: ObjCBool = false
                return FileManager.default.fileExists(atPath: file, isDirectory: &dir)
                    && !dir.boolValue && FileManager.default.isExecutableFile(atPath: file)
            }
            return found ? name : nil
        }
    }

    static func projectArguments(_ project: URL?, enabled: Bool, selection: SavedProject? = nil) -> [String] {
        guard let project else { return [] }
        if !enabled, let selection, selection.path == project.path {
            return [project.path, "--open:\(selection.inode)"]
        }
        return [project.path, enabled ? "--execute" : "0"]
    }

    func open(enableCalls: Bool = false, selected: Bool = false) {
        guard !remote, !enableCalls || project != nil, !checkingSample || project == nil else { return }
        if let project, let savedProject, !savedProject.matches(project) {
            relayNotice = "项目目录已移动或更换。请关闭项目并重新选择可信的 Git 根目录。"
            return
        }
        let path = Self.launchPath
        if enableCalls && Self.tools(on: path).isEmpty {
            relayNotice = "未找到 Claude Code、Codex 或 Antigravity。当前会话已保留，请安装并登录至少一种工具后重新检测。"
            return
        }
        let switching = browser != nil && project != nil && callsEnabled != enableCalls
        stop()
        error = ""
        let task = Process(), parent = Pipe(), answer = Pipe()
        child = task
        parentPipe = parent
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = path
        env.removeValue(forKey: "RELAYCOMB_CONFIG_DIR")
        task.environment = env
        task.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        let entry = Bundle.main.resourceURL!.appendingPathComponent("src/fs_team_preview.py")
        // Restore, retry and execution toggles must never recreate a missing repository.
        let selection = selected && !enableCalls && savedProject == nil
            ? project.flatMap { SavedProject($0, requireGit: false) } : nil
        task.arguments = ["python3", "-ISB", entry.path] +
            Self.projectArguments(project, enabled: enableCalls, selection: selection)
        task.currentDirectoryURL = Bundle.main.resourceURL!
        task.standardInput = parent
        task.standardOutput = answer
        task.standardError = FileHandle.nullDevice
        // Serialize restarts only within this project, so its store lock is released first.
        runner.async {
            do {
                try task.run()
                let line = String(decoding: answer.fileHandleForReading.availableData, as: UTF8.self)
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                DispatchQueue.main.async {
                    guard self.child === task else { return }
                    if let url = URL(string: line), url.host == "127.0.0.1", url.scheme == "http",
                       url.user == nil, url.password == nil, url.query == nil, url.path == "/",
                       let port = url.port, (1...65535).contains(port),
                       let token = url.fragment, !token.isEmpty {
                        if checkingSample { print("PASS · sample service ready") }
                        // The launcher emits its private endpoint only after Host.start()
                        // has validated the transport and recovered the project queue.
                        if let selection, let project = self.project {
                            guard selection.matches(project) else {
                                self.stop()
                                self.error = "项目目录已更换，请重新选择。"
                                return
                            }
                            self.savedProject = selection
                            self.workspace?.projectPrepared(self)
                        }
                        self.callsEnabled = enableCalls
                        self.watch(SummaryReader(port: port, bearer: token))
                        self.browser = Workbench.Browser(endpoint: url, port: port, local: self.project == nil ? nil : self)
                        self.restored = self.project != nil
                    } else {
                        self.error = [
                            "tools": "请安装并登录至少一款工具（Claude Code、Codex 或 Antigravity CLI），或关闭执行后重试。",
                            "nested": "所选目录位于已有 Git 仓库中，请直接打开仓库根目录。",
                            "initialize": "无法初始化 Git。请检查文件夹权限和目录位置，关闭项目后重新选择。",
                            "project": "请检查已有仓库是否有提交记录，并关闭该项目的其他工作台。",
                            "git": "请安装 Git 或 Xcode 命令行工具后重试。"
                        ][line] ?? "请检查 Python 3、Git 和本机目录权限后重试。"
                        try? self.parentPipe?.fileHandleForWriting.close()
                        if checkingSample { print(self.error) }
                    }
                }
                task.waitUntilExit()
            } catch { }
            DispatchQueue.main.async {
                guard self.child === task else { return }
                let rollback = switching && self.browser == nil
                self.stop()
                if rollback {
                    // The project lock permits only one host. Relaunch idle once,
                    // never resume a paid provider automatically after a failure.
                    self.open()
                    self.relayNotice = "切换失败，正在以关闭调用模式恢复项目和已保存草稿。"
                } else if self.error.isEmpty {
                    self.error = "本机工作台已停止。请检查 Python 3 和 Git 后重新打开。"
                }
            }
        }
    }
}

@MainActor private final class TeamWorkspace: ObservableObject {
    @Published private(set) var sessions: [Session] = []
    @Published private(set) var current: Session?
    @Published var picking = false
    private(set) var lastVisited: UUID?
    private var lastLocal: String?
    private let snapshot: URL?
    private var connecting: Session?
    private var confirmingClose = false
    private var terminating = false
    var projects: [Session] { sessions.filter { !$0.sample } }

    init(snapshot: URL? = WorkspaceSnapshot.location) {
        self.snapshot = snapshot
    }

    func restore() {
        guard sessions.isEmpty, let snapshot, let state = WorkspaceSnapshot.read(snapshot) else { return }
        var seen = Set<String>()
        for var item in state.projects {
            guard item.path.hasPrefix("/"), !item.path.contains("\0") else { continue }
            let root = URL(fileURLWithPath: item.path, isDirectory: true)
            guard item.matches(root), seen.insert("\(item.volume):\(item.inode)").inserted else { continue }
            if item.view?.valid == false { item.view = nil }
            let session = Session(project: root, restoring: item)
            session.workspace = self
            sessions.append(session)
            if state.current == item.path { current = session }
            if state.lastVisited == item.path {
                lastVisited = session.id
                lastLocal = item.path
            }
            session.open() // Always starts with calls disabled and no relay.
        }
        let localCount = sessions.count
        if !checkingSample && !CommandLine.arguments.contains("--offline-demo") {
            var seenIDs = Set<UUID>()
            for id in state.remoteIDs ?? [] where seenIDs.insert(id).inserted {
                guard let entry = RelayBookmark.read(id), let (_, invite) = entry.valid() else { continue }
                let session = Session(project: nil, remoteName: "远程 · \(entry.target) · \(invite.port)")
                session.workspace = self
                sessions.append(session)
                if state.currentRemote == id { current = session }
                session.restoreRemote(entry, id: id)
            }
        }
        if localCount != state.projects.count { save() }
    }

    func save() {
        guard let snapshot else { return }
        let state = WorkspaceSnapshot(version: 1, projects: sessions.compactMap(\.savedProject),
                                      current: current?.savedProject?.path, lastVisited: lastLocal,
                                      remoteIDs: sessions.compactMap(\.bookmarkID), currentRemote: current?.bookmarkID)
        do { try state.write(snapshot) }
        catch { NSLog("RelayComb Team could not save the workspace for next launch.") }
    }

    var exitDetails: String? {
        let active = sessions.filter { $0.browser != nil || $0.error.isEmpty }
        guard !active.isEmpty || connecting != nil else { return nil }
        let local = active.filter { $0.project != nil }
        let hosts = local.filter { $0.relay != nil }.count
        let remote = active.filter(\.remote).count + (connecting == nil ? 0 : 1)
        let samples = active.filter(\.sample).count
        var lines: [String] = []
        if !local.isEmpty {
            let running = local.compactMap { $0.summary?.running }.reduce(0, +)
            let queued = local.compactMap { $0.summary?.queued }.reduce(0, +)
            let counts = local.allSatisfy { $0.summary != nil && !$0.unavailable }
                ? "（\(running) 项运行，\(queued) 项排队）" : ""
            lines.append("\(local.count) 个本机项目\(counts)将停止执行。已登记的需求仍保存在本机。")
            lines.append("下次启动会尝试重新打开原目录中的项目。继续执行前需重新开启调用。")
        }
        if hosts > 0 { lines.append("\(hosts) 个项目的托管和邀请将失效，控制端会断开。") }
        if remote > 0 { lines.append("\(remote) 个远程连接将断开，主机任务继续运行。已记住的连接下次启动会在授权有效期内自动重连。") }
        if samples > 0 { lines.append("离线示例会重置。") }
        lines.append("本机项目保留已保存的文字草稿。离线示例和远程连接中的草稿会清空。")
        return lines.joined(separator: "\n")
    }

    func confirmClose(quitting: Bool) -> Bool {
        guard !terminating, let details = exitDetails, !checkingSample else { return true }
        guard !confirmingClose else { return false }
        confirmingClose = true
        defer { confirmingClose = false }
        let alert = NSAlert()
        alert.messageText = quitting ? "退出 RelayComb Team？" : "关闭整个工作台窗口？"
        alert.informativeText = details
        alert.addButton(withTitle: "取消").keyEquivalent = "\r"
        alert.addButton(withTitle: quitting ? "停止并退出" : "停止并关闭").hasDestructiveAction = true
        guard alert.runModal() == .alertSecondButtonReturn else { return false }
        terminating = quitting
        return true
    }

    func join(_ tunnel: ProjectRelay, invite: RelayInvite, remember: Bool, replacing previous: Session? = nil) async throws {
        guard connecting == nil, !checkingSample else { throw RelayFailure.invite }
        let session = Session(project: nil, remoteName: "远程 · \(tunnel.target) · \(invite.port)")
        connecting = session
        defer { connecting = nil }
        do {
            session.workspace = self
            try await session.join(tunnel, invite: invite, remember: remember)
            guard connecting === session else { throw RelayFailure.invite }
            if let previous, previous.remote && previous.browser == nil { close(previous) }
            sessions.append(session)
            show(session)
        } catch {
            session.stop()
            throw error
        }
    }

    func show(_ session: Session?) {
        picking = false
        if let session { lastVisited = session.id }
        if let path = session?.savedProject?.path { lastLocal = path }
        current = session
        save()
    }

    func projectPrepared(_ session: Session) {
        if lastVisited == session.id { lastLocal = session.savedProject?.path }
        save()
    }

    func open(_ directory: URL? = nil, secondSample: Bool = false) {
        guard !checkingSample || directory == nil else { return }
        let root = directory?.standardizedFileURL.resolvingSymlinksInPath()
        if !(checkingSample && secondSample), let existing = sessions.first(where: {
            if $0.remote { return false }
            if $0.project?.path == root?.path { return true }
            guard let root, let url = $0.project else { return false }
            // File identities also deduplicate case variants on case-insensitive volumes.
            guard let lhs = try? url.resourceValues(forKeys: [.fileResourceIdentifierKey]).fileResourceIdentifier,
                  let rhs = try? root.resourceValues(forKeys: [.fileResourceIdentifierKey]).fileResourceIdentifier else { return false }
            return lhs.isEqual(rhs)
        }) {
            show(existing)
            return
        }
        let session = Session(project: root)
        session.workspace = self
        sessions.append(session)
        show(session)
        session.open(selected: root != nil)
    }

    func choose() {
        guard !checkingSample else { return }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = true
        panel.prompt = "打开项目"
        panel.message = "可选择多个可信项目文件夹。无 Git 仓库时将自动创建本地空提交，不纳入已有文件，不上传。默认关闭模型调用，工作记录以明文保存在本机。"
        if panel.runModal() == .OK {
            for url in panel.urls { open(url) }
        }
    }

    func close(_ session: Session) {
        if current === session { current = nil }
        if lastVisited == session.id { lastVisited = nil }
        if lastLocal == session.savedProject?.path { lastLocal = nil }
        session.forgetRemote()
        sessions.removeAll { $0 === session }
        session.stop()
        save()
    }

    func stopAll() {
        // The window is going away. Keep its last saved selection for next launch.
        connecting?.stop()
        connecting = nil
        for session in sessions { session.stop() }
        sessions.removeAll()
        lastVisited = nil
        lastLocal = nil
        current = nil
    }

    static func checkRestore() throws -> Bool {
        guard checkingSample, WorkspaceSnapshot.location == nil else { return false }
        let fm = FileManager.default
        let folder = fm.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: folder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? fm.removeItem(at: folder) }
        let file = folder.appendingPathComponent("state/workspace-v1.json")
        let one = folder.appendingPathComponent("项目 A"), two = folder.appendingPathComponent("项目 B")
        for root in [one, two] {
            try fm.createDirectory(at: root.appendingPathComponent(".git"), withIntermediateDirectories: true)
        }
        let workspace = TeamWorkspace(snapshot: file)
        let first = Session(project: one), second = Session(project: two)
        let remote = Session(project: nil, remoteName: "test")
        workspace.sessions = [first, Session(project: nil), remote, second]
        workspace.show(remote)
        workspace.show(nil)
        guard workspace.current == nil, workspace.lastVisited == remote.id,
              workspace.sessions.contains(where: { $0 === remote }) else { return false }
        guard let focus = TeamViewState.message(["id": "T-7", "tab": "history", "selected": "design",
                                                 "person": "design.agy"]),
              TeamViewState.message(["id": "T-7", "tab": "graph", "selected": "../", "person": ""]) == nil,
              TeamViewState.message(["id": "T-7", "tab": "graph", "selected": "", "person": "", "draft": "x"]) == nil
        else { return false }
        first.savedProject?.view = focus
        workspace.show(first)
        workspace.stopAll()
        workspace.restore()
        guard workspace.sessions.count == 2, let restored = workspace.current,
              restored.project?.path == one.path, restored.savedProject?.view == focus,
              workspace.sessions.allSatisfy({ !$0.callsEnabled && $0.sampleProcess == nil && !$0.hosting }) else { return false }
        workspace.show(nil)
        workspace.stopAll()
        workspace.restore()
        guard workspace.current == nil, let recent = workspace.sessions.first,
              workspace.lastVisited == recent.id else { return false }
        // Replace the second folder at the same path before saving another change.
        try fm.moveItem(at: two, to: folder.appendingPathComponent("old"))
        try fm.createDirectory(at: two.appendingPathComponent(".git"), withIntermediateDirectories: true)
        workspace.show(recent)
        workspace.stopAll()
        workspace.restore()
        guard workspace.sessions.count == 1, let local = workspace.current, local.project?.path == one.path else { return false }
        workspace.close(local)
        workspace.restore()
        guard workspace.sessions.isEmpty else { return false }
        try Data("invalid".utf8).write(to: file)
        workspace.restore()
        return workspace.sessions.isEmpty
    }
}

// Keep WebKit under the translucent titlebar and reserve its actual height in CSS.
private enum TeamCommand: String, CaseIterable {
    case home = "0", switcher = "k", open = "o", team = "1", monitor = "2"
    var key: KeyEquivalent { KeyEquivalent(rawValue.first!) }
    var title: String {
        switch self {
        case .home: return "项目总览"
        case .switcher: return "切换项目"
        case .open: return "打开项目"
        case .team: return "工作台"
        case .monitor: return "监控"
        }
    }
    static let layout = Notification.Name("RelayComb.teamLayout")
}

final class TeamWebView: WKWebView {
    static let barHeight: CGFloat = 52
    var reportWindowMode: ((Bool) -> Void)?
    private var reportedWindowMode: Bool?
    var minimumInset: CGFloat = 0 {
        didSet { if oldValue != minimumInset { updateInset() } }
    }
    private var appliedInset: Int?

    override func layout() {
        super.layout()
        syncWindowMode()
        updateInset()
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        let center = NotificationCenter.default
        center.removeObserver(self, name: NSWindow.didChangeOcclusionStateNotification, object: nil)
        if let window {
            center.addObserver(self, selector: #selector(syncMotion), name: NSWindow.didChangeOcclusionStateNotification, object: window)
        }
        syncMotion()
        // Returning from the monitor may reattach the same view without a resize.
        reportedWindowMode = nil
        syncWindowMode()
        updateInset()
    }

    private func syncWindowMode() {
        // AppKit can reparent the hosting view during its full-screen transition.
        // Reconcile the live window after layout if a notification was missed.
        guard let window, reportWindowMode != nil else { return }
        let mode = window.styleMask.contains(.fullScreen)
        guard mode != reportedWindowMode else { return }
        reportedWindowMode = mode
        DispatchQueue.main.async { [weak self, weak window] in
            guard let self, let window, self.window === window,
                  window.styleMask.contains(.fullScreen) == mode else { return }
            self.reportWindowMode?(mode)
            self.updateInset()
        }
    }

    @objc private func syncMotion() {
        guard appliedInset != nil else { return }
        let paused = window?.occlusionState.contains(.visible) != true
        evaluateJavaScript("document.documentElement.classList.toggle('team-occluded', \(paused))")
    }

    func documentReady() {
        appliedInset = -1
        syncMotion()
        updateInset()
    }

    private func updateInset() {
        guard let window, let appliedInset else { return }
        let overlap = convert(bounds, to: nil).maxY - window.contentLayoutRect.maxY
        let height = Int(max(overlap, safeAreaInsets.top, minimumInset).rounded(.up))
        guard height != appliedInset else { return }
        self.appliedInset = height
        evaluateJavaScript("document.documentElement.style.setProperty('--team-inset','\(height)px')")
    }
}

// Let the OS dictate directly into the focused field. No microphone access,
// shortcut emulation, or transcript forwarding is needed in the native app.
@MainActor private final class TeamDictation: NSObject, WKScriptMessageHandler {
    weak var view: TeamWebView?
    private let port: Int

    init(port: Int, controller: WKUserContentController) {
        self.port = port
        super.init()
        // The main page can request dictation, but cannot manufacture or reuse
        // the trusted click kept in WebKit's isolated client world.
        controller.addUserScript(WKUserScript(source: """
            (() => {
                let click = -Infinity;
                document.addEventListener('click', event => {
                    if (event.isTrusted && event.target.closest?.('[data-team-dictate]'))
                        click = performance.now();
                }, true);
                window.takeTeamDictationClick = () => {
                    const recent = performance.now() - click <= 1000;
                    click = -Infinity;
                    const field = document.activeElement;
                    return recent && document.hasFocus() && document.visibilityState === 'visible'
                        && field instanceof HTMLTextAreaElement && !field.disabled
                        && !field.readOnly && field.getClientRects().length > 0;
                };
            })();
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
        controller.add(self, name: "teamDictate")
    }

    private func active(_ web: TeamWebView) -> Bool {
        guard NSApp.isActive, let window = web.window, window.isKeyWindow,
              window.attachedSheet == nil, !web.isHiddenOrHasHiddenAncestor,
              !web.isLoading, let url = web.url else { return false }
        return url.scheme == "http" && url.host == "127.0.0.1" && url.port == port && url.path == "/"
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard message.name == "teamDictate", message.body as? String == "start",
              message.frameInfo.isMainFrame, origin.protocol == "http", origin.host == "127.0.0.1",
              origin.port == port, let web = view, message.webView === web, active(web) else { return }
        web.evaluateJavaScript("window.takeTeamDictationClick?.()", in: nil, in: .defaultClient) {
            [weak self, weak web] result in
            guard let self, let web, self.active(web) else { return }
            guard !checkingSample, (try? result.get()) as? Bool == true,
                  let focus = web.window?.firstResponder as? NSView,
                  focus === web || focus.isDescendant(of: web),
                  self.startFromEditMenu() else {
                web.evaluateJavaScript("window.teamDictationHelp?.()")
                return
            }
        }
    }

    private func startFromEditMenu() -> Bool {
        // AppKit exposes this system command in Edit, without a public
        // start-dictation selector. Only dispatch the exact enabled menu item.
        guard let edit = NSApp.mainMenu?.items.compactMap(\.submenu).first(where: {
            $0.items.contains { $0.action == #selector(NSText.copy(_:)) } ||
                ["Edit", "编辑", "編輯"].contains($0.title)
        }) else { return false }
        edit.update()
        guard let item = edit.items.first(where: {
            let title = $0.title.trimmingCharacters(in: CharacterSet(charactersIn: "… ."))
            return ["Start Dictation", "开始听写", "開始聽寫"].contains(title)
        }), item.isEnabled, !item.isHidden, let action = item.action else { return false }
        return NSApp.sendAction(action, to: item.target, from: item)
    }
}

// Available only to the active, local Git project. An old session ID can recover a
// receipt after a reconnect, but can never authorize a new dispatch.
@MainActor private final class DispatchBridge: NSObject, WKScriptMessageHandlerWithReply {
    private weak var session: Session?
    private let port: Int

    init(session: Session, port: Int, controller: WKUserContentController) {
        self.session = session
        self.port = port
        super.init()
        controller.addScriptMessageHandler(self, contentWorld: .page, name: "teamDispatch")
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        // A definite local refusal is the only safe reason to remove the pending
        // key. Once a POST starts, a transport error must remain unresolved.
        func refuse(_ reason: String) {
            if (message.body as? [String: Any])?["op"] as? String == "send" {
                replyHandler(["notSent": true], nil)
            } else {
                replyHandler(nil, reason)
            }
        }
        let origin = message.frameInfo.securityOrigin
        guard !checkingSample, message.name == "teamDispatch", message.frameInfo.isMainFrame,
              origin.protocol == "http", origin.host == "127.0.0.1", origin.port == port,
              let session, !session.remote, session.project != nil, !session.unavailable,
              let workspace = session.workspace, workspace.current === session,
              let web = session.browser?.view, web === message.webView, web.url?.path == "/",
              let values = message.body as? [String: Any], let op = values["op"] as? String else {
            return refuse("请在当前本机项目操作")
        }
        let connected = workspace.sessions.filter {
            $0.remote && !$0.unavailable && $0.relay?.isConnected == true && $0.reader != nil
        }
        if op == "list" {
            let hosts = connected.compactMap { target -> [String: Any]? in
                guard let base = session.summary?.dispatchBase,
                      let summary = target.summary, summary.supportsDispatch(base: base),
                      let project = summary.dispatchProject else { return nil }
                return ["id": target.id.uuidString, "name": target.name, "base": base,
                        "project": project, "ready": summary.dispatchReady == true,
                        "ui": summary.dispatchUI ?? "", "core": session.summary?.dispatchCore ?? "",
                        "split": summary.dispatchSplit == true && session.summary?.dispatchReady == true]
            }
            return replyHandler(["hosts": hosts], nil)
        }
        guard let project = values["project"] as? String, !project.isEmpty,
              let host = values["host"] as? String, ["open", "status", "send", "delivery", "combine"].contains(op) else {
            return refuse("请重新选择主机")
        }
        let matches = connected.filter { $0.summary?.dispatchProject == project }
        guard let target = matches.first(where: { $0.id.uuidString == host }) ??
                (op != "send" && matches.count == 1 ? matches.first : nil),
              let endpoint = target.reader else { return refuse("请先恢复远程连接") }
        if op == "open" {
            workspace.show(target)
            if let task = values["task"] as? String, task.wholeMatch(of: #/T-[1-9][0-9]{0,15}/#) != nil {
                target.browser?.view.callAsyncJavaScript("await window.relayCombShowDispatched?.(task)",
                                                       arguments: ["task": task], in: nil, in: .page, completionHandler: nil)
            }
            return replyHandler(["ok": true], nil)
        }
        guard let key = values["key"] as? String, !key.isEmpty, key.utf8.count <= 128 else {
            return refuse("缺少委派标识")
        }
        let split = values["split"] as? Bool == true
        Task { @MainActor in
            guard let source = session.reader else { return refuse("请先恢复本机项目") }
            @MainActor func live() -> Bool {
                session.reader === source && session.browser?.view === web && target.reader === endpoint &&
                target.relay?.isConnected == true && target.summary?.dispatchProject == project
            }
            @MainActor func active() -> Bool {
                live() && workspace.current === session && web.window?.isKeyWindow == true &&
                web.window?.attachedSheet == nil
            }
            if op == "delivery" || op == "combine" {
                guard let bytes = await endpoint.delivery(key: key, project: project), live(),
                      let report = SummaryReader.report(bytes) else {
                    return replyHandler(nil, "交付已变化或不可用，请在远程项目核对")
                }
                if op == "delivery" { return replyHandler(report, nil) }
                guard let stamp = values["stamp"] as? String, stamp == report["stamp"] as? String,
                      case .available(let remote) = await endpoint.read(),
                      remote.dispatchProject == project, remote.dispatchSplit == true,
                      remote.dispatchBase == report["base"] as? String, active() else {
                    return replyHandler(nil, "交付或授权已变化，请重新查看")
                }
                guard let result = await source.combine(key: key, project: project, report: bytes), live() else {
                    return replyHandler(nil, "未确认集成结果，请核对本机候选")
                }
                return replyHandler(result, nil)
            }
            var payload = ["op": "delegateStatus", "key": key, "project": project]
            var local: [String: String] = [:]
            if op == "send" {
                guard let base = values["base"] as? String, let goal = values["goal"] as? String,
                      !goal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                      case .available(let fresh) = await source.read(), fresh.dispatchBase == base,
                      case .available(let remote) = await endpoint.read(), remote.dispatchProject == project,
                      remote.supportsDispatch(base: base), remote.dispatchReady == true, active(),
                      !split || (fresh.dispatchReady == true && remote.dispatchSplit == true) else {
                    return refuse("请核对项目版本和远程执行权限")
                }
                payload["base"] = base
                payload["goal"] = goal
                if split {
                    // After this POST no failure can be reported as notSent.
                    payload["op"] = "coreStart"
                    guard let id = await source.dispatch(payload)?["id"] else {
                        return replyHandler(nil, "请先核对本机分工回执")
                    }
                    local["localId"] = id
                    guard active() else {
                        return replyHandler(["id": "", "state": "unknown", "localId": id], nil)
                    }
                    payload["split"] = "ui"
                }
                payload["op"] = "delegate"
            } else if split {
                let core = await source.dispatch(["op": "coreStatus", "key": key, "project": project])
                local = ["localId": core?["id"] ?? "", "localState": core?["state"] ?? "unknown",
                         "localReason": core?["reason"] ?? "请核对本机分工"]
            }
            guard live(), let result = await endpoint.dispatch(payload), live() else {
                if !local.isEmpty && session.browser?.view === web {
                    local["id"] = ""
                    local["state"] = "unknown"
                    return replyHandler(local, nil)
                }
                return replyHandler(nil, "未取得回执，请恢复连接后核对")
            }
            replyHandler(result.merging(local) { _, value in value }, nil)
        }
    }
}

@MainActor private final class CallBridge: NSObject, WKScriptMessageHandler, NSPopoverDelegate {
    private weak var session: Session?
    private let port: Int
    private let popover = NSPopover()

    init(session: Session, port: Int, controller: WKUserContentController) {
        self.session = session
        self.port = port
        super.init()
        popover.delegate = self
        popover.behavior = .transient
        controller.add(self, name: "teamCalls")
    }

    func popoverDidClose(_ notification: Notification) {
        popover.contentViewController = nil
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard !checkingSample, message.name == "teamCalls", message.frameInfo.isMainFrame,
              origin.protocol == "http", origin.host == "127.0.0.1", origin.port == port,
              let session, !session.remote, session.project != nil, session.workspace?.current === session,
              let web = session.browser?.view, message.webView === web, web.url?.path == "/",
              web.window?.isKeyWindow == true, web.window?.attachedSheet == nil,
              let values = message.body as? [String: Any],
              values["action"] as? String == (session.callsEnabled ? "stopCalls" : "requestCalls"),
              let x = values["x"] as? Double, let y = values["y"] as? Double,
              x.isFinite, y.isFinite, !popover.isShown else { return }
        let center = CGPoint(x: x * web.pageZoom, y: y * web.pageZoom)
        guard web.bounds.contains(center) else { return }
        let stopping = session.callsEnabled
        let close: () -> Void = { [weak self] in self?.popover.close() }
        let card = CallCard(session: session, stopping: stopping, cancel: close) { [weak self, weak web, weak session] in
            guard let self, self.popover.isShown, let web, let session, session.browser?.view === web,
                  session.workspace?.current === session, web.window != nil, session.callsEnabled == stopping else { return }
            self.popover.close()
            session.open(enableCalls: !stopping)
        }
        popover.contentViewController = NSHostingController(rootView: card)
        let radius: CGFloat = stopping ? 15 : 22
        let anchor = CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2)
        popover.show(relativeTo: anchor, of: web, preferredEdge: center.y > web.bounds.midY ? .minY : .maxY)
    }
}

@MainActor private final class TeamViewBridge: NSObject, WKScriptMessageHandler {
    private weak var session: Session?
    private let port: Int

    init(session: Session, port: Int, controller: WKUserContentController) {
        self.session = session
        self.port = port
        super.init()
        controller.add(self, name: "teamView")
        guard session.restored else { return }
        let encoded = session.savedProject?.view.flatMap { try? JSONEncoder().encode($0) }
        let json = encoded.map { String(decoding: $0, as: UTF8.self) } ?? "{}"
        controller.addUserScript(WKUserScript(source: """
            if (location.origin === 'http://127.0.0.1:\(port)' && location.pathname === '/')
                window.relayCombRestoredView = \(json);
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard message.name == "teamView", message.frameInfo.isMainFrame, origin.protocol == "http",
              origin.host == "127.0.0.1", origin.port == port, let session, let web = session.browser?.view,
              message.webView === web, web.url?.path == "/" else { return }
        guard let value = TeamViewState.message(message.body), value != session.savedProject?.view else { return }
        session.savedProject?.view = value
        session.workspace?.save()
    }
}

// Nonpersistent web views share only validated presentation preferences.
@MainActor private final class TeamAppearance: NSObject, WKScriptMessageHandler {
    struct Settings: Codable {
        let theme: String
        let split: Int
        let motion, overview: Bool
        var classic: Bool?
        var valid: Bool { ["system", "light", "dark"].contains(theme) && (45...70).contains(split) }
    }
    static let key = "TeamAppearance.v1"
    private let port: Int
    init(_ controller: WKUserContentController, port: Int) {
        self.port = port
        super.init()
        controller.add(self, name: "teamPreferences")
        let keys = TeamCommand.allCases.map { [$0.title, $0.rawValue.uppercased()] }
        if let encoded = try? JSONEncoder().encode(keys) {
            controller.addUserScript(WKUserScript(source: "window.teamShortcuts = " + String(decoding: encoded, as: UTF8.self),
                                                   injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        if let saved = UserDefaults.standard.data(forKey: Self.key),
           let value = try? JSONDecoder().decode(Settings.self, from: saved), value.valid,
           let encoded = try? JSONEncoder().encode(value) {
            controller.addUserScript(WKUserScript(source: "window.teamPreferences = " + String(decoding: encoded, as: UTF8.self),
                                                  injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
    }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, origin.protocol == "http", origin.host == "127.0.0.1",
              origin.port == port, message.webView?.url?.path == "/", JSONSerialization.isValidJSONObject(message.body),
              let raw = try? JSONSerialization.data(withJSONObject: message.body),
              let value = try? JSONDecoder().decode(Settings.self, from: raw), value.valid,
              let encoded = try? JSONEncoder().encode(value) else { return }
        UserDefaults.standard.set(encoded, forKey: Self.key)
    }
}

struct Workbench: NSViewRepresentable {
    let browser: Browser
    @Binding var fullScreen: Bool
    func makeNSView(context: Context) -> TeamWebView { browser.view }
    func updateNSView(_ view: TeamWebView, context: Context) {
        view.reportWindowMode = { [mode = $fullScreen] enabled in
            if mode.wrappedValue != enabled { mode.wrappedValue = enabled }
        }
        view.minimumInset = fullScreen ? TeamWebView.barHeight : 0
    }
    static func dismantleNSView(_ view: TeamWebView, coordinator: ()) {
        view.reportWindowMode = nil
    }

    @MainActor final class Browser: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
        let view: TeamWebView
        private let port: Int

        fileprivate init(endpoint: URL, port: Int, local: Session? = nil) {
            self.port = port
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .nonPersistent()
            _ = TeamAppearance(config.userContentController, port: port)
            let dictation = TeamDictation(port: port, controller: config.userContentController)
            if let local {
                _ = CallBridge(session: local, port: port, controller: config.userContentController)
                _ = DispatchBridge(session: local, port: port, controller: config.userContentController)
            }
            if let local, local.savedProject != nil {
                _ = TeamViewBridge(session: local, port: port, controller: config.userContentController)
            }
            config.userContentController.addUserScript(WKUserScript(source: """
                document.documentElement.classList.add('native-team');
                window.teamUnifiedToolbar = true;
                document.documentElement.style.setProperty('--team-inset','\(Int(TeamWebView.barHeight))px');
                """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
            view = TeamWebView(frame: .zero, configuration: config)
            super.init()
            dictation.view = view
            view.uiDelegate = self
            view.navigationDelegate = self
            view.underPageBackgroundColor = .windowBackgroundColor
            view.load(URLRequest(url: endpoint))
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            view.documentReady()
            if checkingSample { print("PASS · WebKit document loaded") }
        }
        func shutdown() {
            view.configuration.userContentController.removeScriptMessageHandler(forName: "teamDictate")
            view.configuration.userContentController.removeScriptMessageHandler(forName: "teamCalls")
            view.configuration.userContentController.removeScriptMessageHandler(forName: "teamDispatch", contentWorld: .page)
            view.configuration.userContentController.removeScriptMessageHandler(forName: "teamView")
            view.configuration.userContentController.removeScriptMessageHandler(forName: "teamPreferences")
            view.uiDelegate = nil
            view.navigationDelegate = nil
            view.stopLoading()
            view.loadHTMLString("", baseURL: nil)
        }
        func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
            let origin = frame.securityOrigin
            guard frame.isMainFrame, origin.protocol == "http", origin.host == "127.0.0.1", origin.port == port
            else { completionHandler(nil); return }
            let panel = NSOpenPanel()
            panel.allowsMultipleSelection = parameters.allowsMultipleSelection
            completionHandler(panel.runModal() == .OK ? panel.urls : nil)
        }
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let target = action.request.url
            let download = action.shouldPerformDownload && target?.scheme == "blob"
            let child = action.targetFrame?.isMainFrame == false
            if child && target?.absoluteString == "about:srcdoc" { decisionHandler(.allow); return }
            let origin = download || (child && target?.scheme == "blob") ? target.flatMap { URL(string: String($0.absoluteString.dropFirst(5))) } : target
            guard origin?.scheme == "http", origin?.host == "127.0.0.1", origin?.port == port,
                  origin?.user == nil, origin?.password == nil else {
                decisionHandler(.cancel)
                return
            }
            decisionHandler(download ? .download : .allow)
        }
        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction,
                     didBecome download: WKDownload) { download.delegate = self }
        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                      suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
            let panel = NSSavePanel()
            panel.nameFieldStringValue = suggestedFilename
            completionHandler(panel.runModal() == .OK ? panel.url : nil)
        }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }
    }
}

private struct CallPlan: Decodable, Equatable {
    struct Job: Decodable, Equatable, Identifiable {
        let id, title, roles, version: String
        let rev: Int
        let tools: [String]
        var providers: String {
            tools.map { ["agy": "Antigravity", "claude": "Claude Code", "codex": "Codex"][$0] ?? $0 }.joined(separator: "、")
        }
    }
    let jobs: [Job]
    var count: Int { jobs.count }
}

// Align Team's native chrome with its document and conversation views.
// Keep system controls and SF Symbols on the native control-size scale.
private enum TeamType {
    static let heading = Font.system(size: 16, weight: .semibold)
    static let body = Font.system(size: 14)
    static let detail = Font.system(size: 12)
}

private struct CallCard: View {
    let session: Session
    let stopping: Bool
    let cancel: () -> Void
    let confirm: () -> Void
    @State private var plan: CallPlan?
    @State private var draftWarning = false
    @State private var tools = Session.tools(on: Session.launchPath)
    @State private var loading = true
    @State private var changed = false
    @State private var showingJobs = false
    @State private var showingLimits = false

    private var accent: Color { stopping ? .red : Color(red: 0, green: 0.48, blue: 0.42) }
    private var label: String {
        if stopping { return "停止调用" }
        if let plan, plan.count > 0 { return "开启并领取 \(plan.count) 项需求" }
        return "开启调用"
    }

    private func refresh(submit: Bool = false) async {
        guard session.callsEnabled == stopping else { return }
        loading = true
        defer { loading = false }
        let latest = await session.callPlan()
        guard !Task.isCancelled else { return }
        let found = Session.tools(on: Session.launchPath)
        if submit, latest != nil, latest == plan, stopping || (found == tools && !found.isEmpty) {
            guard let web = session.browser?.view else { return }
            // Await a durable local commit. Only a boolean crosses the native boundary.
            let saved = try? await web.callAsyncJavaScript("return await window.relayCombFlushDrafts()",
                                                          arguments: [:], in: nil, contentWorld: .page) as? Bool
            guard !Task.isCancelled, session.browser?.view === web else { return }
            if saved != true {
                draftWarning = true
                return
            }
            confirm()
            return
        }
        draftWarning = false
        changed = submit
        if submit { showingJobs = true }
        tools = found
        plan = latest
    }

    private var summary: some View {
        VStack(alignment: .leading, spacing: 10) {
            if changed { Text("任务或工具有变化，请重新核对。").foregroundStyle(.orange) }
            if draftWarning {
                Text("草稿尚未保存，当前窗口已保留。请检查连接或关闭弹窗后再试。").foregroundStyle(.orange)
            }
            if session.hosting {
                Label("切换将断开远程托管，恢复时需重新邀请。", systemImage: "network")
            }
            if !stopping {
                if tools.isEmpty {
                    HStack {
                        Label("请安装并登录 Claude Code、Codex 或 Antigravity。", systemImage: "exclamationmark.triangle")
                        Button("重新检测") { Task { await refresh() } }.disabled(loading)
                    }
                } else {
                    Label(tools.joined(separator: "、") + " 可接收需求、交接材料、选定文件和代码差异。", systemImage: "checkmark.shield")
                }
                Label("调用可能产生费用，资源繁忙时自动排队。", systemImage: "creditcard")
            }
            Group {
                if let plan {
                    if plan.jobs.isEmpty {
                        Text(stopping ? "没有正在执行的任务" : "暂无待领取需求")
                    } else {
                        DisclosureGroup(isExpanded: $showingJobs) {
                            ForEach(plan.jobs) { job in
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("\(job.id) · r\(job.rev)　\(job.title)")
                                    Text(job.roles + " · " + job.providers)
                                        .font(TeamType.detail).foregroundStyle(.secondary)
                                }.frame(maxWidth: .infinity, alignment: .leading).padding(.top, 6)
                            }
                        } label: {
                            Text(stopping ? "将停止 \(plan.count) 项需求" : "待领取 · \(plan.count) 项需求")
                                .font(TeamType.body.weight(.semibold))
                        }
                    }
                } else if loading {
                    HStack {
                        ProgressView().controlSize(.small)
                        Text("正在核对项目任务…")
                    }
                } else {
                    HStack {
                        Text("暂时无法读取项目任务").foregroundStyle(.secondary)
                        Spacer()
                        Button("重试") { Task { await refresh() } }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(10)
            .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 12))
            if !stopping {
                DisclosureGroup("排队规则", isExpanded: $showingLimits) {
                    Text("所有项目共享 3 个并发席位，每种工具同时 1 个，每分钟最多启动 12 次。")
                        .frame(maxWidth: .infinity, alignment: .leading)
                }.font(TeamType.detail).foregroundStyle(.secondary)
            }
            if !draftWarning {
                Text("自动保存本机文字草稿，重启后不会自动发送。").font(TeamType.detail).foregroundStyle(.secondary)
            }
        }.font(TeamType.body).fixedSize(horizontal: false, vertical: true)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                Image(systemName: stopping ? "stop.fill" : "bolt")
                    .font(.system(size: 19, weight: .medium))
                    .foregroundStyle(.white).frame(width: 38, height: 38)
                    .background(accent.gradient, in: RoundedRectangle(cornerRadius: 13))
                VStack(alignment: .leading, spacing: 2) {
                    Text(session.name + " · 本机项目").font(TeamType.detail).foregroundStyle(.secondary)
                        .lineLimit(1).truncationMode(.middle).help(session.name)
                    Text(stopping ? "停止模型调用？" : "开启模型调用？").font(TeamType.heading)
                }
            }
            // Keep the task list, warnings and limits in one bounded scroller.
            // Both actions stay visible even when the plan contains long titles.
            ViewThatFits(in: .vertical) {
                summary
                ScrollView { summary.padding(.trailing, 8) }
            }.frame(maxHeight: 320)
            HStack(spacing: 8) {
                Spacer()
                Button("取消", action: cancel).keyboardShortcut(.cancelAction)
                Button(label) { Task { await refresh(submit: true) } }
                    .disabled(loading || plan == nil || (!stopping && tools.isEmpty))
                    .buttonStyle(.borderedProminent).tint(accent)
            }.controlSize(.large).buttonBorderShape(.capsule).padding(.top, 4)
        }
        .padding(16).frame(width: 408)
        .background(LinearGradient(colors: [accent.opacity(0.09), .clear, .clear],
                                   startPoint: .topLeading, endPoint: .bottomTrailing))
        .background(Color(nsColor: .controlBackgroundColor))
        .task { await refresh() }
    }
}

private struct RelaySheet: View {
    @ObservedObject var workspace: TeamWorkspace
    let project: Session?
    var replacing: Session? = nil
    var adding = false
    @Environment(\.dismiss) private var dismiss
    @State private var kind: RelayKind = .ssh
    @State private var target = ""
    @State private var entered = ""
    @State private var remember = true
    @State private var granted: RelayInvite?
    @State private var grantedNumber: Int?
    @State private var consent = false
    @State private var sharePool = false
    @State private var allowRun = false
    @State private var copied = false
    @State private var confirmWithoutCopy = false
    @State private var busy = false
    @State private var failure = ""

    private var valid: Bool {
        !checkingSample && !busy && consent && kind.accepts(target) &&
            (project != nil || RelayInvite(entered) != nil)
    }

    private func copy(_ invitation: RelayInvite) {
        copied = project?.copyInvitation(invitation) == true
        failure = copied ? "" : "复制失败。请检查托管状态和到期时间。"
    }

    private func addInvite(_ session: Session) {
        guard let link = session.relay, session.hosting, !busy else { return }
        busy = true
        failure = ""
        allowRun = session.sharedExecution
        target = link.target
        Task {
            defer { busy = false }
            do {
                granted = try await session.reinvite()
                grantedNumber = session.grants.last?.number
            } catch {
                failure = "未生成新邀请，请检查托管状态、到期时间和中继容量后重试。"
            }
        }
    }

    private func connect() {
        guard valid else { return }
        let tunnel = ProjectRelay(kind: kind, target: target, hosting: project != nil)
        let invite = RelayInvite(entered)
        busy = true
        failure = ""
        entered = ""
        Task {
            defer { busy = false }
            do {
                if let project {
                    granted = try await project.host(tunnel, allowRun: allowRun, sharePool: sharePool)
                    grantedNumber = project.grants.last?.number
                } else if let invite {
                    try await workspace.join(tunnel, invite: invite, remember: remember, replacing: replacing)
                    dismiss()
                }
            } catch {
                let failed = (error as? RelayFailure) ?? (tunnel.kind == .tls ? .tls : .connection)
                failure = failed.rawValue
            }
        }
    }

    @ViewBuilder private var settings: some View {
        Picker("中转方式", selection: $kind) {
            ForEach(RelayKind.allCases, id: \.self) { mode in Text(mode.rawValue).tag(mode) }
        }.pickerStyle(.segmented).labelsHidden()
        .onChange(of: kind) { target = replacing?.previousRoute?.kind == kind ? replacing?.previousRoute?.target ?? "" : ""; consent = false; failure = "" }
        VStack(alignment: .leading, spacing: 6) {
            Text(kind == .ssh ? "受信任的 SSH 别名" : "受信任的 TLS 中继地址").font(.headline)
            TextField(kind == .ssh ? "示例  home-relay" : "server.example.com:443", text: $target)
                .autocorrectionDisabled().onChange(of: target) { consent = false }
            if !target.isEmpty && !kind.accepts(target) {
                Text(kind == .ssh ? "别名须以英文字母开头，可含数字、点、下划线和短横线，最长 63 个字符。" :
                        "请填写主机名与端口，例如 server.example.com:443。")
                    .foregroundStyle(.orange).font(TeamType.detail)
            }
            Text(kind == .ssh
                 ? "请先配好 SSH 免交互登录并核验主机密钥。中转机须设置 GatewayPorts=no，只监听回环。"
                 : "TLS 在中继服务器解密。中继管理员能读取项目内容和邀请令牌，也能在授权范围内提交变更。授权执行后，还可通过主机调用模型。")
                .font(TeamType.detail).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        if let project {
            VStack(alignment: .leading, spacing: 8) {
                Text("授权范围 · 最长 8 小时").font(.headline)
                Text("默认只允许查看项目内容和登记需求。无法修改项目默认配置、管理托管或发布。")
                Toggle("共享主机席位、排队数与本项目执行统计", isOn: $sharePool)
                    .onChange(of: sharePool) { consent = false }
                if sharePool {
                    Text("本次托管的设备可汇总同一主机的资源用量，不包含费用和其他项目名称。")
                        .font(TeamType.detail).foregroundStyle(.secondary)
                }
                Toggle("允许通过主机执行任务和调整当前需求成员", isOn: $allowRun)
                    .onChange(of: allowRun) { consent = false }
                if allowRun {
                    Text(project.callsEnabled
                         ? "模型调用按主机资源排队，可能产生费用。"
                         : "主机调用已关闭，仅可调整当前需求成员。建议先开启调用，再托管以避免重启断线。")
                        .foregroundStyle(.orange)
                }
            }
            .font(TeamType.detail).fixedSize(horizontal: false, vertical: true)
            .padding(12).background(.thinMaterial, in: RoundedRectangle(cornerRadius: 12))
        } else {
            SecureField("粘贴主机发来的邀请", text: $entered).onChange(of: entered) { consent = false }
            Toggle("将邀请保存在本机钥匙串，重启后自动重连", isOn: $remember)
                .font(TeamType.detail).onChange(of: remember) { consent = false }
            Text("仅在原授权内重连。主动断开会移除保存的邀请。")
                .font(TeamType.detail).foregroundStyle(.secondary)
            if !entered.isEmpty && RelayInvite(entered) == nil {
                Text("邀请格式不正确，请重新复制完整邀请。").foregroundStyle(.orange)
            }
        }
        Toggle(isOn: $consent) {
            Text(project == nil
                 ? "我信任这台中转机和项目主机。将通过本机同端口访问远程项目，断开后主机任务继续运行。"
                 : "我信任该中转机，同意持有邀请的人按上述范围访问此项目。")
                .fixedSize(horizontal: false, vertical: true)
        }
        if !failure.isEmpty { Text(failure).foregroundStyle(.orange) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Label(project == nil ? "连接远程开发" : "远程托管 · " + (project?.name ?? ""),
                  systemImage: "network").font(TeamType.heading).lineLimit(1).truncationMode(.middle)
            if let granted {
                Label("邀请 #\(grantedNumber ?? 1) 已生成", systemImage: "checkmark.shield.fill").foregroundStyle(Color.teamJade)
                Text(allowRun ? "已授权查看、登记、执行和调整当前需求成员。" : "只允许查看和登记需求。")
                if let end = project?.sharedUntil {
                    Text("\(target) · 到期 " + end.formatted(date: .abbreviated, time: .shortened))
                        .foregroundStyle(.secondary).lineLimit(2).truncationMode(.middle)
                }
                if !failure.isEmpty { Text(failure).foregroundStyle(.orange) }
                Text("请通过安全渠道把邀请交给受信任的控制端，并单独告知中转地址。关闭此面板后无法再次查看邀请。中继断开时会自动重试，停止托管后邀请失效。")
                Text(copied ? "已复制邀请，两分钟后将从本机剪贴板清除。" : "复制后两分钟，邀请将从本机剪贴板清除。")
                    .foregroundStyle(.secondary).font(TeamType.detail)
                HStack {
                    Spacer()
                    if copied {
                        Button("再次复制邀请") { copy(granted) }
                        Button("完成") { dismiss() }.buttonStyle(.borderedProminent).tint(Color.teamAction)
                    } else {
                        Button("关闭") { confirmWithoutCopy = true }
                        Button("复制邀请") { copy(granted) }.buttonStyle(.borderedProminent).tint(Color.teamAction)
                    }
                }
            } else if adding, let project {
                Text("生成新邀请").font(.headline)
                Text("原邀请和连接保留。新邀请沿用当前权限和到期时间。请仅分享给可信任的控制端。")
                if let end = project.sharedUntil, let link = project.relay {
                    Text(link.kind.rawValue + " · " + link.target + " · 到期 " + end.formatted(date: .abbreviated, time: .shortened))
                        .foregroundStyle(.secondary)
                }
                Text(project.sharedExecution ? "可查看、登记、执行和调整当前需求成员。执行可能产生费用。" : "只允许查看和登记。")
                if !failure.isEmpty { Text(failure).foregroundStyle(.orange) }
                HStack {
                    if busy { ProgressView().controlSize(.small) }
                    Spacer()
                    Button("取消") { dismiss() }.disabled(busy)
                    Button("生成邀请") { addInvite(project) }
                        .buttonStyle(.borderedProminent).tint(Color.teamAction).disabled(busy || !project.hosting)
                }
            } else {
                settings.disabled(busy)
                HStack {
                    if busy { ProgressView().controlSize(.small); Text("正在连接…") }
                    Spacer()
                    Button("取消") { dismiss() }.keyboardShortcut(.cancelAction).disabled(busy)
                    Button(project == nil ? "连接" : "授权并托管", action: connect)
                        .buttonStyle(.borderedProminent).tint(Color.teamAction).disabled(!valid)
                }
            }
        }
        .controlSize(.large).buttonBorderShape(.capsule)
        .padding(16).frame(width: 466).presentationBackground(.ultraThinMaterial)
        .onAppear {
            if let route = replacing?.previousRoute {
                kind = route.kind
                target = route.target
            }
        }
        .interactiveDismissDisabled(busy || (granted != nil && !copied))
        .alert("还没有复制邀请，要关闭吗？", isPresented: $confirmWithoutCopy) {
            Button("返回复制", role: .cancel) {}
            Button("仍然关闭") { dismiss() }
        } message: {
            Text("关闭后无法找回这份邀请。可在「托管中」菜单生成新邀请，或撤销未使用的邀请。")
        }
    }
}

private struct ProjectRow: View {
    @ObservedObject var session: Session
    let selected: Bool
    let highlighted: Bool
    let recent: Bool
    let workspacePicker: Bool
    let parentName: String?
    let choose: () -> Void
    let close: () -> Void
    @State private var confirming = false
    @State private var hovering = false

    // Reserve the same trailing column when a count becomes a review button.
    // Keep the two live counters on stable baselines across all rows.
    private var waitingColumn: CGFloat { workspacePicker ? 42 : 96 }

    private func counter(_ value: Int, _ title: String, _ color: Color) -> some View {
        VStack(alignment: .trailing, spacing: 4) {
            Text("\(value)").font(TeamType.body.weight(.semibold).monospacedDigit()).foregroundStyle(value > 0 ? color : .secondary)
            Text(title).font(TeamType.detail).foregroundStyle(.secondary)
        }.frame(minWidth: 42, alignment: .trailing)
    }

    // Keep /summary count-only. This ephemeral row belongs to the visible home
    // and never enters project restoration or the remote monitoring feed.
    private struct Ticket: Decodable, Equatable {
        let id, stage, title, owner, reason: String
        let rev: Int
    }
    @State private var ticket: Ticket?

    private func readPending() async {
        ticket = nil
        guard !workspacePicker, let view = session.browser?.view else { return }
        while !Task.isCancelled, view === session.browser?.view {
            let raw = try? await view.callAsyncJavaScript("return JSON.stringify(await window.relayCombReadPending?.() ?? null)", arguments: [:], in: nil, contentWorld: .page) as? String
            guard !Task.isCancelled else { return }
            let next = raw.flatMap { try? JSONDecoder().decode(Ticket.self, from: Data($0.utf8)) }
            if next != ticket { ticket = next }
            try? await Task.sleep(for: .seconds(3))
        }
    }

    private func showPending() {
        choose()
        guard let view = session.browser?.view else { return }
        var args: [String: Any] = [:]
        if let ticket { args = ["id": ticket.id, "rev": ticket.rev, "stage": ticket.stage] }
        view.callAsyncJavaScript("window.relayCombShowPending?.(expected)",
                                 arguments: ["expected": args.isEmpty ? NSNull() : args as Any],
                                 in: nil, in: .page, completionHandler: nil)
    }

    private var pending: Bool {
        !workspacePicker && session.error.isEmpty && !session.unavailable &&
        session.browser != nil && (ticket != nil || (session.summary?.waiting ?? 0) > 0)
    }

    @ViewBuilder private var status: some View {
        if !session.error.isEmpty {
            Label(session.remote ? "已断开" : "打开失败", systemImage: "exclamationmark.circle").foregroundStyle(.orange)
        } else if session.unavailable {
            Text("正在重试…").foregroundStyle(.secondary)
        } else if let summary = session.summary {
            counter(summary.running, "运行", Color.teamJade)
            counter(summary.queued, "排队", .indigo)
            if !pending {
                counter(summary.waiting, "待处理", .orange)
                    .frame(width: waitingColumn, alignment: .trailing)
            }
        } else {
            Text("正在连接…").foregroundStyle(.secondary)
        }
    }

    private var detail: String {
        if session.sample { return "模拟回复 · 关闭后重置" }
        var info = [String]()
        if session.hosting { info.append("远程托管中") }
        if session.remote { info.append("远程连接") }
        if let parentName { info.append(parentName) }
        if let summary = session.summary {
            info.append("\(summary.total) 项需求")
            if summary.paused > 0 { info.append("\(summary.paused) 项暂停") }
        }
        if !session.remote {
            info.append(session.callsEnabled ? "调用已开启" : "调用已关闭")
        }
        return info.joined(separator: " · ")
    }

    var body: some View {
        HStack(spacing: 12) {
            Button(action: choose) {
                HStack(spacing: 12) {
                    Image(systemName: session.remote ? "network" : session.sample ? "play.rectangle.fill" : "folder.fill")
                        .font(.title2).foregroundStyle(Color.teamJade.gradient)
                        .frame(width: 38, height: 38)
                        .background(Color.teamJade.opacity(0.10), in: RoundedRectangle(cornerRadius: 12))
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            Text(session.name).font(TeamType.body.weight(.semibold)).truncationMode(.middle).help(session.name)
                            if recent {
                                Text("上次访问").font(TeamType.detail.weight(.medium))
                                    .padding(.horizontal, 8).padding(.vertical, 3)
                                    .background(Color.teamJade.opacity(0.12), in: Capsule())
                                    .fixedSize()
                            } else if selected {
                                Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.teamJade)
                                    .accessibilityLabel("当前项目")
                            }
                        }
                        if pending, let ticket {
                            HStack(spacing: 6) {
                                Text(ticket.title).font(TeamType.detail.weight(.medium))
                                if ticket.owner != "你" { Text(ticket.owner).foregroundStyle(.secondary) }
                                Text(ticket.reason).foregroundStyle(.orange).layoutPriority(1)
                            }.font(TeamType.detail).help([ticket.title, ticket.owner, ticket.reason].joined(separator: " · "))
                        } else {
                            Text(detail).font(TeamType.detail).foregroundStyle(.secondary).help(detail)
                        }
                    }.lineLimit(1)
                    Spacer(minLength: 0)
                    status
                }
                .contentShape(Rectangle())
            }.buttonStyle(.plain)
            if pending {
                Button(action: showPending) {
                    HStack(spacing: 4) {
                        Text("\(max(1, session.summary?.waiting ?? 0)) 待处理").monospacedDigit()
                        Image(systemName: "chevron.right").font(.caption2)
                    }
                }
                .buttonStyle(.bordered).tint(.orange)
                .frame(width: waitingColumn, alignment: .trailing)
                .help("前往「\(session.name)」的待处理需求")
            }
            Button("关闭项目", systemImage: "xmark.circle.fill") { confirming = true }
                .buttonStyle(.plain).labelStyle(.iconOnly)
                .foregroundStyle(.secondary).help("关闭\(session.name)")
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(Color.teamJade.opacity(highlighted ? 0.14 : hovering ? 0.07 : 0), in: RoundedRectangle(cornerRadius: 14))
        .task(id: session.browser.map { ObjectIdentifier($0.view) }) { await readPending() }
        .onHover { hovering = $0 }
        .alert("关闭「\(session.name)」？", isPresented: $confirming) {
            Button("取消", role: .cancel) {}
            Button("关闭", role: .destructive, action: close)
        } message: {
            Text(session.remote ? "只断开本机连接，主机上的任务会继续运行。" :
                session.sample ? "此示例的任务与草稿会清空。" :
                (session.hosting ? "托管将停止，邀请将失效。" : "") +
                "该项目下次不会自动打开。正在执行的任务会停止，本机已保存的文字草稿可在重新打开后恢复。已登记的需求和其他项目不受影响。")
        }
    }
}

private struct ProjectList: View {
    @ObservedObject var workspace: TeamWorkspace
    let sessions: [Session]
    var highlight: UUID?

    var body: some View {
        LazyVStack(spacing: 2) {
            ForEach(sessions) { item in
                let duplicate = workspace.projects.contains { $0 !== item && $0.name == item.name }
                ProjectRow(session: item, selected: item === workspace.current,
                           highlighted: highlight == item.id,
                           recent: !workspace.picking && workspace.lastVisited == item.id,
                           workspacePicker: workspace.picking, parentName: duplicate ? item.project?.deletingLastPathComponent().lastPathComponent : nil,
                           choose: { workspace.show(item) }, close: { workspace.close(item) })
            }
        }
    }
}

private struct ProjectPicker: View {
    @ObservedObject var workspace: TeamWorkspace
    @State private var query = ""
    @State private var index = 0
    @FocusState private var focused: Bool

    private var results: [Session] {
        workspace.sessions.filter { query.isEmpty || $0.name.localizedStandardContains(query) }
    }

    var body: some View {
        VStack(spacing: 12) {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("切换项目", text: $query).textFieldStyle(.plain).font(TeamType.body)
                    .focused($focused)
                    .onSubmit { if results.indices.contains(index) { workspace.show(results[index]) } }
                    .onKeyPress(.upArrow) { index = max(0, index - 1); return .handled }
                    .onKeyPress(.downArrow) { index = max(0, min(results.count - 1, index + 1)); return .handled }
                Button("完成") { workspace.picking = false }.keyboardShortcut(.cancelAction)
            }.padding(.horizontal, 8)
            Divider()
            if results.isEmpty {
                Text(query.isEmpty ? "打开项目后，可在这里快速切换" : "没有匹配的项目")
                    .foregroundStyle(.secondary).frame(height: 75)
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        ProjectList(workspace: workspace, sessions: results,
                                    highlight: results.indices.contains(index) ? results[index].id : nil)
                    }
                    .frame(height: min(322, CGFloat(results.count) * 64))
                    .onChange(of: index) {
                        if results.indices.contains(index) { proxy.scrollTo(results[index].id) }
                    }
                }
            }
            Divider()
            HStack {
                Button("项目总览", systemImage: "house") { workspace.show(nil) }
                Button("离线示例", systemImage: "play.rectangle") { workspace.open() }
                Spacer()
                Button("打开项目…", systemImage: "folder.badge.plus") { workspace.choose() }
                    .buttonStyle(.borderedProminent).tint(Color.teamAction)
            }
            .controlSize(.large).buttonBorderShape(.capsule)
        }
        .padding(16).frame(width: 590)
        .presentationBackground(.ultraThinMaterial)
        .onChange(of: results.map(\.id)) { index = 0 }
        .onAppear {
            index = results.firstIndex { $0 === workspace.current } ?? 0
            focused = true
        }
    }
}

private struct QueueButton: View {
    @ObservedObject var workspace: TeamWorkspace
    var body: some View {
        Button("项目队列 · \(workspace.sessions.count)", systemImage: "square.stack.3d.up") {
            workspace.picking = true
        }
        .labelStyle(.titleAndIcon).keyboardShortcut(TeamCommand.switcher.key).help("切换项目 (⌘K)")
    }
}

// Decorative brand artwork, independent of project activity and team membership.
private struct HomeOrbit: View {
    @Environment(\.colorScheme) private var scheme
    private let symbols = ["chevron.left.forwardslash.chevron.right", "checkmark", "paperplane.fill",
                           "bubble.left.and.bubble.right.fill", "paintbrush.pointed.fill", "point.3.connected.trianglepath.dotted"]
    private var links: [CGPoint] {
        [CGPoint(x: 40, y: 94), CGPoint(x: 92, y: 25), CGPoint(x: 196, y: 25),
         CGPoint(x: 248, y: 94), CGPoint(x: 196, y: 163), CGPoint(x: 92, y: 163)]
    }

    var body: some View {
        ZStack {
            let center = CGPoint(x: 144, y: 94)
            Path { path in
                path.addLines(links)
                path.closeSubpath()
            }
            .stroke(Color.teamJade.opacity(0.28), style: StrokeStyle(lineWidth: 1.5, lineCap: .round, dash: [1, 6]))
            Path { path in
                for point in links {
                    path.move(to: point)
                    path.addLine(to: center)
                }
            }
            .stroke(Color.teamJade.opacity(0.32), lineWidth: 1.5)
            ForEach(symbols.indices, id: \.self) { index in
                Image(systemName: symbols[index])
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(index.isMultiple(of: 3) ? Color.indigo :
                        scheme == .dark ? Color.mint : Color(red: 0.02, green: 0.42, blue: 0.39))
                    .frame(width: 44, height: 44)
                    .background(.regularMaterial, in: Circle())
                    .overlay(Circle().strokeBorder(.white.opacity(scheme == .dark ? 0.20 : 0.85)))
                    .shadow(color: Color.teamJade.opacity(0.13), radius: 8, y: 5)
                    .position(links[index])
            }
            Image(nsImage: NSApp.applicationIconImage)
                .resizable().frame(width: 100, height: 100)
                .shadow(color: Color.teamJade.opacity(0.18), radius: 14, y: 8)
        }
        .frame(width: 288, height: 188)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

private struct TeamMotionEnabled: EnvironmentKey {
    static let defaultValue = true
}

private extension EnvironmentValues {
    var teamMotionEnabled: Bool {
        get { self[TeamMotionEnabled.self] }
        set { self[TeamMotionEnabled.self] = newValue }
    }
}

private struct HomeEntry: View {
    let symbol: String
    let title: String
    let detail: String
    let accent: Color
    var primary = false
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    @Environment(\.teamMotionEnabled) private var motionEnabled
    private var reduceMotion: Bool { systemReduceMotion || !motionEnabled }
    @Environment(\.accessibilityReduceTransparency) private var opaque
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.isEnabled) private var enabled
    @State private var hovering = false
    private let shape = RoundedRectangle(cornerRadius: 22, style: .continuous)

    @ViewBuilder private var plate: some View {
        if primary {
            shape.fill(LinearGradient(colors: [Color(red: 0.02, green: 0.50, blue: 0.43),
                                               Color(red: 0.01, green: 0.32, blue: 0.32)],
                                      startPoint: .topLeading, endPoint: .bottomTrailing))
        } else if opaque {
            shape.fill(Color(nsColor: .controlBackgroundColor))
        } else {
            #if compiler(>=6.2)
            if #available(macOS 26, *) {
                shape.fill(.clear).glassEffect(.regular.interactive(), in: shape)
            } else {
                shape.fill(.regularMaterial)
            }
            #else
            shape.fill(.regularMaterial)
            #endif
        }
    }

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Image(systemName: symbol)
                        .font(.system(size: 19, weight: .medium))
                        .foregroundStyle(primary ? .white : accent)
                        .frame(width: 38, height: 38)
                        .background(primary ? .white.opacity(0.15) : accent.opacity(0.12), in: Circle())
                    Spacer()
                    Image(systemName: "arrow.up.right")
                        .font(.body.weight(.semibold))
                        .offset(x: hovering && !reduceMotion ? 2 : 0, y: hovering && !reduceMotion ? -2 : 0)
                }
                .padding(.bottom, 8)
                Text(title).font(TeamType.heading)
                Text(detail).font(TeamType.detail)
                    .foregroundStyle(primary ? Color.white.opacity(0.93) : .secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .foregroundStyle(primary ? Color.white : .primary)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .padding(16)
            .background { plate }
            .overlay(shape.strokeBorder(primary ? .white.opacity(0.24) :
                .primary.opacity(contrast == .increased ? 0.48 : 0.06)))
            .shadow(color: (primary ? accent : .black).opacity(hovering ? 0.14 : 0.06), radius: 12, y: 5)
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: hovering)
        .onHover { hovering = $0 && enabled }
        .accessibilityLabel(title).accessibilityHint(detail)
    }
}

private struct ProjectPortfolio: View {
    @ObservedObject var workspace: TeamWorkspace
    @State private var expanded = false

    private func connected(_ s: Session) -> Bool {
        !s.sample && s.error.isEmpty && !s.unavailable && s.browser != nil &&
            (!s.remote || s.relay?.isConnected == true) && s.summary != nil
    }

    private func suggestion(_ sessions: [Session]) -> (Session, String)? {
        if let s = sessions.first(where: { ($0.summary?.waiting ?? 0) > 0 }) {
            return (s, "有待处理需求")
        }
        if let s = sessions.first(where: { ($0.summary?.paused ?? 0) > 0 }) {
            return (s, "有暂停任务")
        }
        if let s = sessions.first(where: { ($0.summary?.queued ?? 0) > 0 }) {
            return (s, "查看排队原因")
        }
        return nil
    }

    var body: some View {
        // Reuse each session's existing summary reader. This view issues no requests.
        TimelineView(.periodic(from: .now, by: 3)) { _ in
            let projects = workspace.projects
            let live = projects.filter { connected($0) }
            let totals = PortfolioTotals(projects.map { connected($0) ? $0.summary?.portfolio : nil })
            DisclosureGroup(isExpanded: $expanded) {
                VStack(alignment: .leading, spacing: 8) {
                    if totals.missing > 0 {
                        Text("\(totals.missing) 个项目数据未知，未计入统计。请检查连接、执行状态及主机共享范围。")
                            .foregroundStyle(.secondary)
                    }
                    if !totals.pools.isEmpty {
                        ForEach(totals.pools.indices, id: \.self) { i in
                            let pool = totals.pools[i]
                            HStack {
                                Text("主机 \(i + 1)")
                                ProgressView(value: Double(pool.busy), total: Double(pool.limit))
                                    .frame(maxWidth: 144).tint(Color.teamAction)
                                    .accessibilityLabel("主机 \(i + 1) 占用率")
                                Text("\(pool.busy)/\(pool.limit) 占用 · \(pool.waiting) 排队")
                            }
                            ForEach(live.filter { $0.summary?.portfolio?.host == pool.host }, id: \.id) { project in
                                if let metrics = project.summary?.portfolio {
                                    Button {
                                        workspace.show(project)
                                    } label: {
                                        HStack {
                                            Text(project.name).lineLimit(1).truncationMode(.middle)
                                            Spacer()
                                            Text("启动 \(metrics.starts) · 完成 \(metrics.completed) · 失败 \(metrics.failed)")
                                            Image(systemName: "chevron.right")
                                        }
                                    }
                                    .buttonStyle(.link)
                                    .help("打开此项目，沿用当前授权")
                                }
                            }
                        }
                        let mean = totals.finished > 0 ? "\(totals.duration / totals.finished) 秒" : "未知"
                        let cost = totals.estimate?.formatted(.currency(code: "CNY")) ?? "未知"
                        Text("项目累计启动 \(totals.starts) 次 · 完成 \(totals.completed) · 失败 \(totals.failed) · 平均耗时 \(mean) · 估算费用 \(cost)")
                        let unresolved = max(0, totals.starts - totals.finished)
                        Text("未结束或未分类 \(unresolved) 次 · 均值仅统计完成与失败。主机占用含同机其他项目。估算费用以人民币计。")
                            .foregroundStyle(.secondary)
                    }
                    if let (project, reason) = suggestion(live) {
                        Button {
                            workspace.show(project)
                        } label: {
                            Label("建议查看「\(project.name)」· \(reason)", systemImage: "arrow.right.circle")
                                .lineLimit(1).truncationMode(.middle)
                        }
                        .buttonStyle(.link)
                        .help("打开项目查看详情，不会移交任务")
                    }
                }
                .font(TeamType.detail.monospacedDigit())
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 6)
            } label: {
                HStack {
                    Label("资源与效率", systemImage: "server.rack").font(TeamType.body.weight(.medium))
                    Spacer()
                    Text("\(live.count)/\(projects.count) 项目在线")
                    if totals.pools.isEmpty {
                        Text("资源与费用未知")
                    } else {
                        Text("\(totals.pools.count) 台主机 · \(totals.busy)/\(totals.capacity) 占用 · \(totals.waiting) 排队")
                    }
                }
                .font(TeamType.detail.monospacedDigit())
            }
        }
        .padding(.horizontal, 8)
    }
}

private struct ProjectHome: View {
    @ObservedObject var workspace: TeamWorkspace
    let showMonitor: () -> Void
    @State private var joining = false
    @State private var query = ""
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceTransparency) private var opaque

    private var visible: [Session] {
        var items = workspace.sessions.filter { query.isEmpty || $0.name.localizedStandardContains(query) }
        if let index = items.firstIndex(where: { $0.id == workspace.lastVisited }) {
            let latest = items.remove(at: index)
            items.insert(latest, at: 0)
        }
        func priority(_ session: Session) -> Int {
            if !session.error.isEmpty || session.unavailable { return 0 }
            guard let summary = session.summary else { return 3 }
            if summary.waiting > 0 || summary.paused > 0 { return 0 }
            if summary.running > 0 || summary.queued > 0 { return 1 }
            return 2
        }
        return items.sorted { priority($0) < priority($1) }
    }

    private var hero: some View {
        HStack(spacing: 24) {
            VStack(alignment: .leading, spacing: 12) {
                Label("团队工作台", systemImage: "hexagon.fill")
                    .font(.headline)
                    .foregroundStyle(scheme == .dark ? Color.mint : Color(red: 0.02, green: 0.40, blue: 0.36))
                Text("项目总览")
                    .font(.system(size: 28, weight: .semibold)).accessibilityAddTraits(.isHeader)
                Text("选择一个项目，或先用离线示例体验团队协作。")
                    .font(TeamType.body).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            HomeOrbit()
        }
    }

    private var entries: some View {
        HStack(spacing: 16) {
            HomeEntry(symbol: "folder.badge.plus", title: "打开项目…", detail: "选择文件夹，自动初始化 Git",
                      accent: Color.teamJade, primary: true) { workspace.choose() }
                .keyboardShortcut(TeamCommand.open.key)
            HomeEntry(symbol: "network", title: "连接远程开发", detail: "通过 SSH 或 TLS 中继加入",
                      accent: .indigo) { joining = true }
                .disabled(checkingSample)
            HomeEntry(symbol: "play.fill", title: "离线示例", detail: "模拟团队协作，关闭后重置",
                      accent: Color.teamJade) { workspace.open() }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var returnActions: some View {
        HStack(spacing: 12) {
            if let last = workspace.sessions.first(where: { $0.id == workspace.lastVisited }) {
                Button("继续 · " + last.name, systemImage: "arrow.uturn.forward") { workspace.show(last) }
                    .lineLimit(1).truncationMode(.middle)
                    .buttonStyle(.borderedProminent).tint(Color.teamAction)
                    .help("返回「\(last.name)」")
            }
            Spacer()
            Button("打开项目…", systemImage: "folder.badge.plus") { workspace.choose() }
                .keyboardShortcut(TeamCommand.open.key)
            Button("连接远程开发", systemImage: "network") { joining = true }
                .disabled(checkingSample)
            Button("离线示例", systemImage: "play") { workspace.open() }
        }
        .controlSize(.large)
    }

    private var queue: some View {
        VStack(spacing: 12) {
            HStack(spacing: 10) {
                Text("项目总览").font(TeamType.heading).accessibilityAddTraits(.isHeader)
                Text("\(workspace.sessions.count)").font(TeamType.body.weight(.semibold).monospacedDigit())
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .background(.primary.opacity(0.06), in: Capsule())
                Spacer()
                if workspace.sessions.count > 3 || !query.isEmpty {
                    HStack(spacing: 6) {
                        Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                        TextField("搜索项目", text: $query)
                            .textFieldStyle(.plain)
                            .onSubmit { if let first = visible.first { workspace.show(first) } }
                        if !query.isEmpty {
                            Button("清除搜索", systemImage: "xmark.circle.fill") { query = "" }
                                .labelStyle(.iconOnly).buttonStyle(.plain).help("清除搜索")
                        }
                    }
                    .padding(.horizontal, 12).padding(.vertical, 7)
                    .frame(width: 200)
                    .background(.thinMaterial, in: Capsule())
                }
            }
            Group {
                if visible.isEmpty {
                    Text("没有匹配的项目").foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, minHeight: 64)
                } else {
                    ProjectList(workspace: workspace, sessions: visible)
                }
            }
            .padding(8)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 22))
            .overlay(RoundedRectangle(cornerRadius: 22).stroke(.primary.opacity(0.06)))
        }
    }

    var body: some View {
        GeometryReader { geometry in
            ScrollView {
                VStack(alignment: .leading, spacing: workspace.sessions.isEmpty ? 24 : 16) {
                    if workspace.sessions.isEmpty {
                        hero
                        entries
                    } else {
                        returnActions
                        if !workspace.projects.isEmpty { ProjectPortfolio(workspace: workspace) }
                        queue
                    }
                }
                .frame(maxWidth: workspace.sessions.isEmpty ? 940 : .infinity)
                .padding(workspace.sessions.isEmpty ? 16 : 8)
                .frame(maxWidth: .infinity, minHeight: geometry.size.height,
                       alignment: workspace.sessions.isEmpty ? .center : .top)
            }
        }
        .background {
            ZStack {
                Color(nsColor: .windowBackgroundColor)
                if !opaque && workspace.sessions.isEmpty {
                    LinearGradient(colors: [.mint.opacity(0.10), .clear, .indigo.opacity(0.07)],
                                   startPoint: .bottomLeading, endPoint: .topTrailing)
                    RadialGradient(colors: [Color.teamJade.opacity(0.17), .clear],
                                   center: UnitPoint(x: 0.74, y: 0.29), startRadius: 0, endRadius: 390)
                }
            }.ignoresSafeArea()
        }
        .frame(minWidth: 820, minHeight: 580)
        .navigationTitle("RelayComb Team")
        .sheet(isPresented: $joining) { RelaySheet(workspace: workspace, project: nil) }
        .toolbarBackground(.hidden, for: .windowToolbar)
        .toolbar {
            ToolbarItem(placement: .navigation) {
                TeamModePicker(monitoring: false, switchMode: showMonitor)
            }
            ToolbarItem(placement: .primaryAction) { QueueButton(workspace: workspace) }
        }
    }
}

private struct MobilePairingSheet: View {
    @ObservedObject var session: Session
    @Environment(\.dismiss) private var dismiss
    @State private var allowRun = false
    @State private var copied = false

    // Rasterize at a whole number of pixels per module with a white quiet zone.
    static func qr(_ value: String) -> CGImage? {
        guard let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
        filter.setValue(Data(value.utf8), forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")
        guard let symbol = filter.outputImage else { return nil }
        let scale = max(1, floor(240 / (symbol.extent.width + 8)))
        let framed = symbol.composited(over: CIImage(color: .white))
            .cropped(to: symbol.extent.insetBy(dx: -4, dy: -4))
            .transformed(by: .init(scaleX: scale, y: scale))
        return CIContext().createCGImage(framed, from: framed.extent)
    }

    private var permission: String {
        session.sharedExecution ? "允许执行和调整当前需求成员" : "仅查看与登记需求"
    }

    @ViewBuilder private var content: some View {
        switch session.mobilePhase {
        case .idle:
            Text("让同一局域网中的 iPad 或 Android 设备通过 SSH 访问这个项目。扫码后仍需在这台 Mac 上批准。")
            Toggle("允许执行任务和调整当前需求成员", isOn: $allowRun)
            Text(allowRun ? (session.callsEnabled
                            ? "设备调用将按这台 Mac 的资源排队，可能产生费用。"
                            : "模型调用已关闭，仅可调整成员。切换调用状态将断开连接。")
                 : "设备可以查看和登记需求。批准方案和发布仍需在 Mac 上完成。")
                .foregroundStyle(allowRun ? Color.orange : .secondary)
            if !session.mobileError.isEmpty { Text(session.mobileError).foregroundStyle(.orange) }
            HStack {
                Button("取消") { dismiss() }.keyboardShortcut(.cancelAction)
                Spacer()
                Button("生成二维码") {
                    copied = false
                    Task { await session.hostMobile(allowRun: allowRun) }
                }.keyboardShortcut(.defaultAction)
            }
        case .starting, .stopping:
            ProgressView().controlSize(.small).frame(maxWidth: .infinity)
        case .ready(let value, let deadline):
            Text("打开移动端工作台，扫描二维码。请勿转发或截屏。")
            if let image = Self.qr(value) {
                Image(decorative: image, scale: 1).interpolation(.none)
                    .frame(maxWidth: .infinity).privacySensitive()
            }
            HStack {
                Text(timerInterval: Date()...max(Date(), deadline), countsDown: true)
                    .monospacedDigit().foregroundStyle(.secondary)
                Spacer()
                Button(copied ? "已复制配对码" : "复制配对码") { copied = session.copyMobile() }
                    .help("仅复制到这台 Mac。配对或过期后清除。")
            }
            Button("取消配对", role: .cancel) { Task { await session.stopMobile() } }
        case .request(let address, let deadline):
            Text("允许这台设备连接？").font(TeamType.heading)
            Text("设备地址 \(address)").monospacedDigit()
            Text(permission + " · 最长 8 小时")
            Text("只批准刚由你扫码的设备。").foregroundStyle(.secondary)
            HStack {
                Text(timerInterval: Date()...max(Date(), deadline), countsDown: true).monospacedDigit()
                Spacer()
                Button("拒绝", role: .cancel) { Task { await session.answerMobile(false) } }
                Button("批准连接") { Task { await session.answerMobile(true) } }
                    .buttonStyle(.borderedProminent)
            }
        case .authorizing:
            ProgressView("正在建立 SSH 连接…").controlSize(.small)
            Button("取消配对") { Task { await session.stopMobile() } }
        case .connected, .disconnected:
            if case .connected = session.mobilePhase {
                Label("设备已连接", systemImage: "checkmark.circle.fill").foregroundStyle(Color.teamJade)
            } else {
                Label("设备离线，等待重新连接", systemImage: "wifi.slash")
            }
            Text(permission)
            if let end = session.sharedUntil {
                Text("授权至 " + end.formatted(date: .abbreviated, time: .shortened))
                    .foregroundStyle(.secondary)
            }
            HStack {
                Button("撤销授权", role: .destructive) {
                    Task { await session.stopMobile(); dismiss() }
                }
                Spacer()
                Button("完成") { dismiss() }.keyboardShortcut(.defaultAction)
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Label("连接移动设备 · " + session.name, systemImage: "iphone.and.ipad")
                .font(TeamType.heading).lineLimit(1).truncationMode(.middle)
            content.font(TeamType.body).fixedSize(horizontal: false, vertical: true)
        }.padding(22).frame(width: 408, alignment: .leading)
            .interactiveDismissDisabled(session.hasMobile && !session.mobilePhase.paired)
            .onDisappear {
                if session.hasMobile && !session.mobilePhase.paired {
                    Task { await session.stopMobile() }
                }
            }
    }
}

private struct TeamSurface: View {
    @ObservedObject var workspace: TeamWorkspace
    @ObservedObject var session: Session
    let showMonitor: () -> Void
    @State private var fullScreen = false
    @State private var requirement = ""
    @State private var callSheet = false
    @State private var sharing = false
    @State private var mobileSheet = false
    @State private var reconnecting = false
    @State private var disconnecting = false
    @State private var confirmStopHosting = false
    @State private var addingInvite = false
    @State private var revokeGrant: HostedGrant?
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast

    private var title: String { session.sample ? "离线示例 · 模拟回复" : session.name }
    private var subtitle: String {
        if session.remote {
            if !session.error.isEmpty { return "远程连接已断开" }
            if session.unavailable { return "主机暂时无法访问，正在重试…" }
            return requirement.isEmpty ? "远程连接" : requirement
        }
        if !session.recoveringLinks.isEmpty { return "中继正在重新连接…" }
        if session.hasMobile {
            if case .disconnected = session.mobilePhase { return "移动设备离线 · 等待重新连接" }
            return session.mobilePhase.paired ? "移动设备已连接" : "正在连接移动设备…"
        }
        if session.hosting { return "RelayComb Team · 远程托管中" }
        if session.sample { return requirement.isEmpty ? "关闭后重置" : requirement + " · 关闭后重置" }
        if session.browser == nil { return session.error.isEmpty ? "正在连接本机服务…" : "本机服务未启动" }
        if session.unavailable { return "本机服务暂不可用，正在重试…" }
        return requirement.isEmpty ? "本机项目" : requirement
    }

    @ViewBuilder private var navigationButtons: some View {
        Button("项目总览", systemImage: "house") { workspace.show(nil) }
            .labelStyle(.iconOnly).keyboardShortcut(TeamCommand.home.key).help("项目总览 (⌘0)")
        if session.browser != nil {
            Button("选择需求", systemImage: "list.bullet") { command("tasks") }
                .labelStyle(.iconOnly).help("选择需求 · " + requirement)
        }
    }

    private func command(_ name: String) {
        guard let view = session.browser?.view, workspace.current === session else { return }
        view.callAsyncJavaScript("window.teamToolbar?.(name)", arguments: ["name": name],
                                 in: nil, in: .page, completionHandler: nil)
    }

    @ViewBuilder private var projectButtons: some View {
        if let browser = session.browser {
            if session.project != nil && !session.remote && !checkingSample {
                let stopping = session.callsEnabled
                Button {
                    Task { @MainActor in
                        let clear = try? await browser.view.evaluateJavaScript("!document.querySelector('dialog[open]')") as? Bool
                        guard clear == true, workspace.current === session, session.browser === browser,
                              stopping == session.callsEnabled else { return }
                        callSheet = true
                    }
                } label: {
                    Label(stopping ? "停止调用" : "开启调用", systemImage: stopping ? "stop.circle.fill" : "play.circle.fill")
                        .symbolRenderingMode(.hierarchical)
                        .foregroundStyle(stopping ? Color.red : Color.teamJade)
                }
                .labelStyle(.titleAndIcon)
                .help(stopping ? "调用已开启，查看停止选项" : "查看待领取需求并开启模型调用")
                .popover(isPresented: $callSheet) {
                    CallCard(session: session, stopping: stopping, cancel: { callSheet = false }) {
                        guard callSheet, workspace.current === session, session.browser === browser,
                              session.callsEnabled == stopping else { return }
                        callSheet = false
                        session.open(enableCalls: !stopping)
                    }
                }
            }
            Button("执行概览", systemImage: "list.bullet.rectangle") { command("overview") }
                .labelStyle(.iconOnly).help("当前需求、成员与交付物")
        }
        QueueButton(workspace: workspace)
        if session.remote {
            Button("断开", systemImage: "network.slash") { disconnecting = true }
                .labelStyle(.titleAndIcon)
        }
        if session.project != nil {
            Menu {
                if session.hasMobile {
                    Button("移动设备详情…", systemImage: "iphone.and.ipad") { mobileSheet = true }
                    Button("停止托管…", systemImage: "stop.circle") { confirmStopHosting = true }
                } else if session.hosting {
                    if let relay = session.relay { Text(relay.kind.rawValue + " · " + relay.target) }
                    Text(session.sharedExecution ? "允许执行与调整当前需求成员" : "仅查看与登记")
                    if let end = session.sharedUntil {
                        Text("到期时间 " + end.formatted(date: .abbreviated, time: .shortened))
                    }
                    Divider()
                    Button("生成新邀请…", systemImage: "person.badge.plus") { addingInvite = true }
                        .disabled(session.grants.count >= 8)
                    if session.grants.count >= 8 { Text("最多 8 份，请先撤销不用的邀请") }
                    if session.grants.count > 1 {
                        Menu("撤销指定邀请") {
                            ForEach(session.grants) { grant in
                                Button("邀请 #\(grant.number)…") { revokeGrant = grant }
                            }
                        }
                    }
                    Button("停止托管…", systemImage: "stop.circle") { confirmStopHosting = true }
                } else {
                    Button("连接移动设备…", systemImage: "iphone.and.ipad") { mobileSheet = true }
                        .disabled(session.browser == nil || session.relay != nil || checkingSample)
                    Button("远程托管…", systemImage: "network") { sharing = true }
                        .disabled(session.browser == nil || session.relay != nil)
                }
            } label: {
                Label(session.hosting ? "托管中" : "远程", systemImage: "network")
            }.labelStyle(.titleAndIcon)
            .alert("停止托管「\(session.name)」？", isPresented: $confirmStopHosting) {
                Button("取消", role: .cancel) {}
                Button("停止托管", role: .destructive) { Task { await session.stopHosting() } }
            } message: {
                Text("所有控制端将断开，当前邀请失效。本机任务继续执行。如需新邀请，请在「远程」中重新授权。")
            }
        }
        Menu {
            Button("打开项目…", systemImage: "folder") { workspace.choose() }
                .keyboardShortcut(TeamCommand.open.key)
            if session.browser != nil {
                Button("新建需求…", systemImage: "plus") { command("new") }
                Button("随手问", systemImage: "sparkles") { command("ask-panel") }
                Divider()
                Button("对话布局") { command("chat") }
                Button("经典布局") { command("classic") }
                Button("协作图") { command("graph") }
                Button("需求记忆") { command("history") }
                Button("流程编排") { command("recipe") }
                Button("工作台设置…", systemImage: "gearshape") { command("preferences") }
            }
            Divider()
            Button("切换到监控", systemImage: "waveform.path.ecg", action: showMonitor)
                .keyboardShortcut(TeamCommand.monitor.key)
        } label: {
            Label("更多", systemImage: "ellipsis.circle")
        }.labelStyle(.iconOnly).help("项目、布局与设置")
    }

    private var material: some View {
        GeometryReader { proxy in
            let inset = proxy.safeAreaInsets.top
            let top = fullScreen ? max(inset, TeamWebView.barHeight) : inset
            let tint = Color(nsColor: .windowBackgroundColor)
            if top > 0 {
                if reduceTransparency || contrast == .increased {
                    tint.frame(height: top).offset(y: -inset)
                } else {
                    Rectangle().fill(.ultraThinMaterial)
                        .overlay(tint.opacity(0.08))
                        .mask(LinearGradient(stops: [
                            .init(color: .black, location: 0),
                            .init(color: .black.opacity(0.76), location: 0.60),
                            .init(color: .clear, location: 1)
                        ], startPoint: .top, endPoint: .bottom))
                        .frame(height: top + 6).offset(y: -inset)
                }
            }
        }
        .allowsHitTesting(false).accessibilityHidden(true)
    }

    private var fullScreenBar: some View {
        HStack(spacing: 10) {
            navigationButtons
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(TeamType.body.weight(.semibold)).truncationMode(.middle)
                Text(subtitle).font(TeamType.detail).foregroundStyle(.secondary)
            }.lineLimit(1)
            Spacer(minLength: 8)
            projectButtons
        }
        .teamBarButtons()
        .controlSize(.large)
        .padding(.horizontal, 12)
        .frame(height: TeamWebView.barHeight)
    }

    var body: some View {
        ZStack {
            if let browser = session.browser {
                Workbench(browser: browser, fullScreen: $fullScreen)
                    .onReceive(browser.view.publisher(for: \.title).removeDuplicates()) { title in
                        requirement = title == "RelayComb · 团队工作台" ? "" : String((title ?? "").prefix(120))
                    }
                    .id(ObjectIdentifier(browser))
                    .ignoresSafeArea(.container, edges: .top)
            } else if !session.error.isEmpty {
                ContentUnavailableView {
                    Label(session.remote ? "远程连接已断开" : "工作台未能打开", systemImage: "exclamationmark.triangle")
                } description: { Text(session.error) } actions: {
                    if session.remote {
                        Button("重新连接…") { reconnecting = true }
                        Button("回到项目总览") { workspace.show(nil) }
                    } else {
                        Button("以关闭调用模式重新打开") { session.open() }
                    }
                }
            } else {
                ProgressView(session.retryNumber > 0 ?
                    "正在重连远程项目 · \(session.retryNumber)/\(RelayBookmark.delays.count)" : "正在打开团队工作台…")
            }
        }
        .frame(minWidth: 820, maxWidth: .infinity, minHeight: 580, maxHeight: .infinity)
        .trackTeamFullscreen($fullScreen)
        .overlay { material }
        .overlay(alignment: .top) {
            if fullScreen {
                VStack(spacing: 0) {
                    fullScreenBar
                    Spacer(minLength: 0)
                }.ignoresSafeArea(.container, edges: .top)
            }
        }
        .navigationTitle(title).navigationSubtitle(subtitle)
        .toolbarBackground(.hidden, for: .windowToolbar)
        .toolbar(fullScreen ? .hidden : .automatic, for: .windowToolbar)
        .toolbar {
            ToolbarItemGroup(placement: .navigation) { navigationButtons }
            ToolbarItemGroup(placement: .primaryAction) { projectButtons }
        }
        .sheet(isPresented: $reconnecting) { RelaySheet(workspace: workspace, project: nil, replacing: session) }
        .sheet(isPresented: $mobileSheet) { MobilePairingSheet(session: session) }
        .sheet(isPresented: $sharing) { RelaySheet(workspace: workspace, project: session) }
        .sheet(isPresented: $addingInvite) { RelaySheet(workspace: workspace, project: session, adding: true) }
        .alert(item: $revokeGrant) { grant in
            Alert(title: Text("撤销邀请 #\(grant.number)？"),
                  message: Text("使用该邀请的控制端将断开，其他邀请继续有效。"),
                  primaryButton: .destructive(Text("撤销")) { Task { await session.revoke(grant) } },
                  secondaryButton: .cancel(Text("取消")))
        }
        .onChange(of: session.hosting) { if !session.hosting { sharing = false } }
        .alert("断开与远程项目的连接？", isPresented: $disconnecting) {
            Button("取消", role: .cancel) {}
            Button("断开", role: .destructive) { workspace.close(session) }
        } message: { Text("断开并移除本机保存的邀请。主机上的任务会继续运行。") }
        .alert("工作台提示", isPresented: Binding(
            get: { !session.relayNotice.isEmpty }, set: { if !$0 { session.relayNotice = "" } }
        )) { Button("知道了") {} } message: { Text(session.relayNotice) }
    }
}

// Defer creating the monitor (and reading its settings) until the user requests it.
private struct PreviewMonitor: View {
    @StateObject private var monitor = Monitor()
    @StateObject private var bridge = CanvasBridge()
    let onBack: () -> Void

    var body: some View {
        Studio(returnToTeam: onBack, m: monitor, bridge: bridge)
    }
}

@MainActor private final class TeamTermination: NSObject, NSApplicationDelegate {
    weak var workspace: TeamWorkspace?
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        workspace?.confirmClose(quitting: true) == false ? .terminateCancel : .terminateNow
    }
}

// NSWindow uses a single delegate. Intercept just the close decision while
// forwarding SwiftUI's existing window and full-screen behavior.
private struct TeamCloseObserver: NSViewRepresentable {
    let workspace: TeamWorkspace
    final class Anchor: NSView {
        let gate = Gate()
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            gate.attach(window)
            DispatchQueue.main.async { [weak self, weak window] in
                guard let self, let window, self.window === window, window.delegate !== self.gate else { return }
                self.gate.attach(window)
            }
        }
    }

    final class Gate: NSObject, NSWindowDelegate {
        weak var workspace: TeamWorkspace?
        private weak var observed: NSWindow?
        private weak var previous: NSWindowDelegate?

        func attach(_ window: NSWindow?) {
            if let observed, observed.delegate === self { observed.delegate = previous }
            observed = window
            previous = window?.delegate
            window?.delegate = self
        }

        func windowShouldClose(_ sender: NSWindow) -> Bool {
            guard workspace?.confirmClose(quitting: false) != false else { return false }
            return previous?.windowShouldClose?(sender) != false
        }

        override func responds(to selector: Selector!) -> Bool {
            super.responds(to: selector) || previous?.responds(to: selector) == true
        }

        override func forwardingTarget(for selector: Selector!) -> Any? {
            previous?.responds(to: selector) == true ? previous : super.forwardingTarget(for: selector)
        }
    }

    func makeNSView(context: Context) -> Anchor {
        let anchor = Anchor()
        anchor.gate.workspace = workspace
        return anchor
    }
    func updateNSView(_ view: Anchor, context: Context) {}
    static func dismantleNSView(_ view: Anchor, coordinator: ()) { view.gate.attach(nil) }
}

private struct TeamWindow: View {
    let termination: TeamTermination
    @StateObject private var workspace = TeamWorkspace()
    @Binding var monitoring: Bool
    @State private var sampleBridge: CanvasBridge?
    @State private var homeVisible = false
    @AppStorage(TeamAppearance.key) private var presentation: Data?

    private var preferences: TeamAppearance.Settings? {
        guard let presentation,
              let settings = try? JSONDecoder().decode(TeamAppearance.Settings.self, from: presentation),
              settings.valid else { return nil }
        return settings
    }

    private var teamColorScheme: ColorScheme? {
        switch preferences?.theme {
        case "dark": return .dark
        case "light": return .light
        default: return nil
        }
    }

    private func showMonitor() { monitoring = true }
    private func showTeam() { monitoring = false }

    var body: some View {
        ZStack {
            if monitoring {
                if checkingSample {
                    // Never initialize Monitor, read settings, or run a collector during QA.
                    if let sampleBridge {
                        RelayCombCanvas(minimumTopInset: 0, url: nil, bridge: sampleBridge)
                            .ignoresSafeArea(.container, edges: .top)
                            .navigationTitle("离线监控")
                    }
                } else {
                    PreviewMonitor(onBack: showTeam)
                }
            } else if let active = workspace.current {
                TeamSurface(workspace: workspace, session: active, showMonitor: showMonitor)
                    .id(active.id)
            } else {
                ProjectHome(workspace: workspace, showMonitor: showMonitor)
                    .environment(\.teamMotionEnabled, preferences?.motion != false)
                    .onAppear { homeVisible = true }
                    .onDisappear { homeVisible = false }
            }
        }
        .preferredColorScheme(monitoring ? nil : teamColorScheme)
        .background { TeamCloseObserver(workspace: workspace) }
        .onAppear {
            termination.workspace = workspace
            workspace.restore()
            if !checkingSample && CommandLine.arguments.contains("--offline-demo") && workspace.sessions.isEmpty {
                workspace.open()
            }
        }
        .sheet(isPresented: $workspace.picking) { ProjectPicker(workspace: workspace) }
        .task {
            if checkingSample {
                DispatchQueue.main.asyncAfter(deadline: .now() + 65) { exit(1) }
                await checkSample()
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: TeamCommand.layout)) { event in
            guard !monitoring, let classic = event.object as? Bool else { return }
            workspace.current?.browser?.view.evaluateJavaScript("window.teamLayout?.(\(classic))")
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.willTerminateNotification)) { _ in
            workspace.stopAll()
        }
        .onDisappear { workspace.stopAll() }
    }

    private func checkSample() async {
        func verify(_ message: String, attempts: Int = 70, _ check: () async -> Bool) async {
            for _ in 0..<attempts {
                if await check() { print("PASS · \(message)"); return }
                try? await Task.sleep(for: .milliseconds(100))
            }
            print("FAIL · \(message)")
            exit(1)
        }
        // Optional offline fixture only. Render this view, never the desktop or another window.
        func captureHome(_ name: String) async {
            guard checkingSample, CommandLine.arguments.contains("--capture-home") else { return }
            try? await Task.sleep(for: .milliseconds(320))
            await verify("offline project home " + name) {
                guard homeVisible, !monitoring, workspace.current == nil,
                      workspace.sessions.allSatisfy(\.sample),
                      let root = NSApp.windows.first(where: {
                          ($0.delegate as? TeamCloseObserver.Gate)?.workspace === workspace
                      })?.contentView,
                      let bitmap = root.bitmapImageRepForCachingDisplay(in: root.bounds) else { return false }
                root.cacheDisplay(in: root.bounds, to: bitmap)
                guard let data = bitmap.representation(using: .png, properties: [:]) else { return false }
                let url = FileManager.default.temporaryDirectory
                    .appendingPathComponent("RelayComb-home-\(name)-\(UUID()).png")
                do { try data.write(to: url, options: .withoutOverwriting) } catch { return false }
                print("QA · \(url.path)")
                return true
            }
        }
        await captureHome("start")
        await verify("portfolio host deduplication, legacy summaries, partial costs and active runs", attempts: 1) {
            PortfolioTotals.check()
        }
        await verify("calls off by default, explicit activation without a count, no model in sample", attempts: 1) {
            let project = URL(fileURLWithPath: "/tmp/sample App")
            return !Session(project: project).callsEnabled &&
                Session.projectArguments(project, enabled: false) == [project.path, "0"] &&
                Session.projectArguments(project, enabled: true) == [project.path, "--execute"] &&
                Session.projectArguments(nil, enabled: true).isEmpty
        }
        await verify("isolated project restore, home, recency, zero calls, replaced folder and explicit close", attempts: 1) {
            (try? TeamWorkspace.checkRestore()) == true
        }
        await verify("dispatch baseline, legacy host and minimal receipt", attempts: 1) {
            var state = ProjectSummary(running: 0, queued: 0, waiting: 0, total: 0, paused: 0)
            guard !state.supportsDispatch(base: "a") else { return false }
            state.dispatchBase = "a"
            state.dispatchProject = "example"
            state.dispatchReady = true
            return state.supportsDispatch(base: "a") && !state.supportsDispatch(base: "b") &&
                SummaryReader.receipt(Data(#"{"id":"T-1","extra":"ignore"}"#.utf8), status: false) == ["id": "T-1"] &&
                SummaryReader.receipt(Data(#"{"id":"","state":"unknown"}"#.utf8), status: true)?["state"] == "unknown" &&
                SummaryReader.receipt(Data(#"{"id":"","state":"done"}"#.utf8), status: true) == nil
        }
        await verify("split delivery schema and bounded receipt", attempts: 1) {
            let valid = Data(#"{"id":"T-4","rev":1,"seq":3,"stamp":"s","base":"b","docs":{"pm":"plan"},"files":{"a":"test"},"patch":"change","check":null}"#.utf8)
            guard var report = SummaryReader.report(valid), report["stamp"] as? String == "s" else { return false }
            report["token"] = "unexpected"
            guard let invalid = try? JSONSerialization.data(withJSONObject: report) else { return false }
            return SummaryReader.report(invalid) == nil &&
                SummaryReader.report(valid + Data(repeating: 32, count: 1_500_000)) == nil
        }
        await verify("offline invitation validation, loopback SSH and TLS launch options") { ProjectRelay.checkOffline() }
        await verify("offline mobile QR, approval, reconnect and session teardown", attempts: 1) {
            Session.checkMobilePairing()
        }
        await verify("offline bookmark validity, retry scheduling, cancellation and revocation") { Session.checkRecovery() }
        await verify("opt-in remote execution and missing tools") {
            ShareRequest("shareStart", allowRun: false).allowRun == false && ShareRequest("shareStart", allowRun: true).allowRun == true &&
            ShareRequest("shareStop").allowRun == nil && ShareRequest("shareAdd", id: UUID()).allowRun == nil &&
            Session.tools(on: "").isEmpty
        }
        workspace.open()
        guard let session = workspace.current else { exit(1) }
        await verify("sample tasks and team graph rendered in WKWebView") {
            guard let view = session.browser?.view, view.window != nil else { return false }
            return (try? await view.evaluateJavaScript("""
                document.querySelectorAll('.ticket').length === 2 &&
                !!document.querySelector('#canvas .rc6g-port') &&
                typeof window.webkit?.messageHandlers?.teamDictate?.postMessage === 'function' &&
                !window.webkit?.messageHandlers?.teamView && !window.relayCombRestoredView &&
                document.querySelector('#rail').textContent.includes('离线示例')
                """)) as? Bool == true
        }
        guard let browser = session.browser, let window = browser.view.window, let firstHost = session.sampleProcess,
              let demo = Bundle.main.url(forResource: "Demo", withExtension: "html"),
              let html = try? String(contentsOf: demo, encoding: .utf8),
              let start = html.firstIndex(of: "\n") else {
            print("FAIL · missing team window or offline Demo.html")
            exit(1)
        }
        let view = browser.view
        await verify("single toolbar routes to requirements without replacing a modal", attempts: 1) {
            (try? await view.evaluateJavaScript("""
                (() => {
                    window.teamToolbar('tasks');
                    const sheet = document.querySelector('#modal[open]');
                    window.teamToolbar('preferences');
                    const ok = sheet && document.activeElement.id === 'modalTitle' &&
                        document.querySelectorAll('dialog[open]').length === 1 &&
                        document.querySelector('#top').offsetHeight === 0;
                    sheet?.querySelector('[data-act=close]').click();
                    return !!ok;
                })()
                """)) as? Bool == true
        }
        #if TEAM_REVIEW_QA
        await verify("same-name documents remain isolated between revisions in WKWebView", attempts: 1) {
            await ReviewAcceptance.versions(view)
        }
        await verify("native accessibility names and keyboard navigation in WKWebView", attempts: 1) {
            await ReviewAcceptance.access(view)
        }
        await ReviewAcceptance.capturePDF(view)
        #endif
        for (index, selector) in [".viewer-md table", ".viewer-is-pdf iframe", ".viewer-image",
                                  ".viewer-is-page iframe[sandbox]", ".viewer-is-html iframe[sandbox]"].enumerated() {
            _ = try? await view.evaluateJavaScript("document.querySelector('[data-desk=\"example:\(index)\"]')?.click()")
            await verify("offline example in WebKit · \(selector)") {
                (try? await view.evaluateJavaScript("""
                    (() => {
                        const node = document.querySelector('#viewer \(selector)');
                        return !!node && node.offsetWidth > 0 && (node.tagName !== 'IMG' || node.naturalWidth > 0);
                    })()
                    """)) as? Bool == true
            }
            #if TEAM_REVIEW_QA
            if index == 1 {
                await verify("PDFKit renders both reviewed PDF pages with distinct visible content", attempts: 1) {
                    await ReviewAcceptance.pdf(view)
                }
            }
            #endif
        }
        _ = try? await view.evaluateJavaScript("document.querySelector('.viewer-graph').click()")
        await verify("all members, 13 direct contacts, Shift+Enter and keyboard mention without a sheet") {
            (try? await view.evaluateJavaScript("""
                (() => {
                    const input = document.querySelector('#dock textarea[name=command]');
                    if (!input || !input.offsetWidth) return false;
                    const fill = text => { input.value = text; input.dispatchEvent(new Event('input')); };
                    fill('＠设计');
                    const option = [...document.querySelectorAll('#dock .target')].find(b =>
                        b.querySelector('span')?.textContent === '设计师');
                    if (!option) return false;
                    const rows = [...document.querySelectorAll('#canvas [data-member]')];
                    const links = [...document.querySelectorAll('#canvas path[data-contact]')];
                    const press = (options = {}) => input.dispatchEvent(new KeyboardEvent(
                        'keydown', { key:'Enter', cancelable:true, bubbles:true, ...options }
                    ));
                    const untouched = press({shiftKey:true}) && input.value === '＠设计';
                    const choose = !press() && input.value.trim() === '@设计师';
                    const ok = untouched && choose && rows.length === 14 && links.length === 13 &&
                        !!document.querySelector('[data-contact=design].rc6g-direct') &&
                        !!document.querySelector('[data-member^="design."].rc6g-mentioned') &&
                        document.querySelector('#dock .route small')?.textContent.includes('@') &&
                        !document.querySelector('dialog[open]');
                    fill('');
                    return ok;
                })()
                """)) as? Bool == true
        }
        await verify("member-first inspector in WebKit, including member and node controls") {
            (try? await view.evaluateJavaScript("""
                (() => {
                    document.querySelector('#canvas [data-stage="design"]')?.click();
                    const lens = document.querySelector('#lens');
                    const profile = lens.querySelector('.member-info details');
                    const settings = lens.querySelector('.node-settings');
                    if (!profile || !settings) return false;
                    const size = sel => getComputedStyle(lens.querySelector(sel)).fontSize;
                    const ready = !profile.open && !profile.querySelector('.member-actions')?.offsetHeight &&
                        !profile.innerText.includes('Antigravity') && size('.node-title h2') === '13px' &&
                        size('.member-id b') === '13px' && size('.member-state') === '12px' &&
                        lens.scrollWidth <= lens.clientWidth + 1 &&
                        profile.getBoundingClientRect().bottom <= lens.getBoundingClientRect().bottom;
                    profile.open = settings.open = true;
                    const actions = [...profile.querySelectorAll('.member-actions button')].map(b => b.getBoundingClientRect());
                    const icons = [...profile.querySelectorAll('.member-actions button')].every(b =>
                        b.querySelector('svg') && b.title && b.getAttribute('aria-label') && !b.textContent);
                    const visible = icons && actions.length === 2 && Math.abs(actions[0].top - actions[1].top) <= 1 &&
                        profile.scrollWidth <= profile.clientWidth + 1 &&
                        !!profile.querySelector('.member-duty')?.offsetHeight &&
                        !!settings.querySelector('[data-act="template:design"]')?.offsetHeight;
                    profile.open = settings.open = false;
                    return ready && visible;
                })()
                """)) as? Bool == true
        }

        await verify("local Markdown and exact original text in WebKit", attempts: 1) {
            (try? await view.callAsyncJavaScript("""
                const { bindDelivery } = await import(location.origin + '/delivery.js');
                const section = document.createElement('details');
                const body = document.createElement('div');
                body.className = 'details';
                section.append(body);
                section.open = true;
                const text = '# 标题\\n\\n- **验收**\\n\\n<img src="bad">';
                bindDelivery(section, text);
                const ok = body.querySelector('h1')?.textContent === '标题' &&
                    body.querySelector('li strong')?.textContent === '验收' && !body.querySelector('img');
                body.querySelector('button').click();
                return ok && body.querySelector('.delivery-raw')?.textContent === text;
                """, arguments: [:], in: nil, contentWorld: .page)) as? Bool == true
        }
        await verify("floating local query keeps history folded, graph size and main draft intact") {
            (try? await view.evaluateJavaScript("""
                (() => {
                    const panel = document.querySelector('#team-ask');
                    const graph = document.querySelector('#canvas');
                    const draft = document.querySelector('#dock textarea');
                    if (!panel || !graph || !draft) return false;
                    const frame = () => JSON.stringify(graph.getBoundingClientRect());
                    const before = frame(), text = draft.value;
                    document.querySelector('[data-act="ask-panel"]').click();
                    panel.querySelector('.askList [data-index="0"]').click();
                    panel.querySelector('[data-ask=more]').click();
                    panel.querySelector('.moreAsk [data-index="1"]').click();
                    const ok = panel.offsetWidth > 0 && panel.querySelector('.askPrevious')?.hidden &&
                        panel.querySelector('.askQ')?.textContent === '查看当前分工' &&
                        frame() === before && draft.value === text;
                    panel.querySelector('[data-ask=close]').click();
                    return ok;
                })()
                """)) as? Bool == true
        }
        await verify("close and quit guards attached to the live workspace") {
            window.delegate is TeamCloseObserver.Gate && termination.workspace === workspace &&
            workspace.exitDetails?.contains("草稿") == true
        }
        func verifyChrome(_ message: String, fullScreen: Bool) async {
            var stable = 0
            var last = ""
            await verify(message, attempts: 140) {
                let full = window.styleMask.contains(.fullScreen)
                let overlap = view.convert(view.bounds, to: nil).maxY - window.contentLayoutRect.maxY
                let top = Int(max(overlap, view.safeAreaInsets.top, view.minimumInset).rounded(.up))
                let metrics = try? await view.evaluateJavaScript("""
                    (() => {
                        const bg = getComputedStyle(document.body).backgroundColor;
                        const y = document.querySelector('#conversation').getBoundingClientRect().top;
                        const oneBar = document.querySelector('#top').offsetHeight === 0 && typeof window.teamToolbar === 'function';
                        const inset = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--team-inset'));
                        return {
                            ok: document.documentElement.classList.contains('native-team') &&
                                oneBar && inset === \(top) && Math.abs(y - \(top)) <= 1 &&
                                bg === 'rgba(0, 0, 0, 0)',
                            details: [innerWidth, innerHeight, inset, y, bg].join(' / ')
                        };
                    })()
                    """) as? [String: Any]
                let details = metrics?["details"] as? String ?? "no DOM"
                let current = "full=\(full) visible=\(window.isVisible) active=\(NSApp.isActive) key=\(window.isKeyWindow) " +
                    "min=\(view.minimumInset) top=\(top) web=\(details)"
                if current != last {
                    print("QA · \(current)")
                    stable = 0
                    last = current
                }
                guard view.window === window, window.isVisible, full == fullScreen,
                      fullScreen ? view.minimumInset >= TeamWebView.barHeight : view.minimumInset == 0,
                      top > 0, metrics?["ok"] as? Bool == true else {
                    stable = 0
                    return false
                }
                stable += 1
                return stable >= 5
            }
        }
        let testFullScreen = CommandLine.arguments.contains("--check-fullscreen")
        var observers: [NSObjectProtocol] = []
        defer { for observer in observers { NotificationCenter.default.removeObserver(observer) } }
        if testFullScreen {
            for name in [NSWindow.willEnterFullScreenNotification, NSWindow.didEnterFullScreenNotification,
                         NSWindow.willExitFullScreenNotification, NSWindow.didExitFullScreenNotification] {
                observers.append(NotificationCenter.default.addObserver(
                    forName: name, object: window, queue: .main
                ) { event in print("QA · \(event.name.rawValue)") })
            }
            // A direct command-line launch can create a visible background window.
            // AppKit can roll a Space transition back before didEnter in this state.
            // Normal launches never take focus programmatically.
            if NSApp.activationPolicy() != .regular { NSApp.setActivationPolicy(.regular) }
            NSApp.activate(ignoringOtherApps: true)
            window.makeKeyAndOrderFront(nil)
            #if TEAM_REVIEW_QA
            print("QA · foreground active=\(NSApp.isActive), key=\(window.isKeyWindow), visible=\(window.isVisible)")
            #endif
            await verify("foreground QA window ready for Space transition") {
                NSApp.isActive && window.isKeyWindow && window.isVisible && !window.inLiveResize
            }
            if window.styleMask.contains(.fullScreen) { window.toggleFullScreen(nil) }
        }
        await verifyChrome("team content clears the native title bar",
                           fullScreen: !testFullScreen && window.styleMask.contains(.fullScreen))
        if testFullScreen {
            window.toggleFullScreen(nil)
            await verifyChrome("full-screen controls clear the workbench", fullScreen: true)
            // Wait for the AppKit space transition to finish before reversing it.
            try? await Task.sleep(for: .milliseconds(1250))
            window.toggleFullScreen(nil)
            await verifyChrome("window restored after full screen", fullScreen: false)
        }

        for classic in [true, false] {
            NotificationCenter.default.post(name: TeamCommand.layout, object: classic)
            await verify(classic ? "View menu selects Classic" : "View menu restores chat and shares native shortcuts") {
                (try? await view.evaluateJavaScript("""
                    !!document.querySelector('.shell') &&
                    document.querySelector('.shell').classList.contains('workbench') !== \(classic) &&
                    !document.querySelector('#top .layout-switch') &&
                    window.teamShortcuts?.length === \(TeamCommand.allCases.count)
                    """)) as? Bool == true
            }
        }
        var projectionDiagnostic = ""
        await verify("home pending projection selects a specific requirement and responsible node") {
            let result = (try? await view.callAsyncJavaScript("""
                    const item = await window.relayCombReadPending();
                    if (!item?.title || !item.owner || !item.reason || !item.stage || !item.rev) return 'missing pending';
                    window.relayCombShowPending(item);
                    const active = document.querySelector("#rail .ticket[aria-pressed=true]");
                    if (active?.dataset.act !== 'switch:' + item.id) return 'task selection mismatch';
                    if (document.querySelector('#lens').dataset.node !== item.id + '|' + item.stage + '|graph')
                        return document.querySelector('dialog[open]') ? 'dialog open' : 'node selection mismatch';
                    return 'ok';
                """, arguments: [:], in: nil, contentWorld: .page)) as? String ?? "projection script failed"
            if result != projectionDiagnostic && result != "ok" { print("QA · " + result) }
            projectionDiagnostic = result
            return result == "ok"
        }
        await verify("unsent workbench draft") {
            (try? await view.evaluateJavaScript("""
                (() => {
                    if (!document.querySelector('#modal[open]'))
                        document.querySelector('#rail [data-act="new"]')?.click();
                    const field = document.querySelector('#modal[open] input:not([type=hidden]), #modal[open] textarea');
                    if (!field) return false;
                    field.value = 'RelayComb QA draft';
                    return true;
                })()
                """)) as? Bool == true
        }
        workspace.open(secondSample: true)
        guard let second = workspace.current, second !== session,
              let secondHost = second.sampleProcess, secondHost !== firstHost else { exit(1) }
        await verify("two isolated team hosts and no shared draft") {
            guard let other = second.browser?.view, other.window === window,
                  other.configuration.websiteDataStore !== view.configuration.websiteDataStore,
                  view.window == nil, firstHost.isRunning, secondHost.isRunning else { return false }
            return (try? await other.evaluateJavaScript("""
                document.querySelectorAll('.ticket').length === 2 && !document.querySelector('#modal[open]')
                """)) as? Bool == true
        }
        workspace.show(nil)
        await verify("project home shows both active summaries") {
            homeVisible && workspace.sessions.count == 2 && session.summary?.total == 2 &&
                second.summary?.total == 2 && firstHost.isRunning && secondHost.isRunning &&
                workspace.lastVisited == second.id
        }
        await captureHome("queue")
        workspace.show(session)
        await verify("first workbench and draft restored after visiting project home") {
            guard session.browser === browser, view.window === window else { return false }
            return (try? await view.evaluateJavaScript("""
                document.querySelector('#modal[open] input:not([type=hidden]), #modal[open] textarea')?.value === 'RelayComb QA draft'
                """)) as? Bool == true
        }
        workspace.close(second)
        await verify("closing just the second project leaves the first host active") {
            workspace.sessions.count == 1 && workspace.current === session && firstHost.isRunning &&
                workspace.lastVisited == session.id && session.sampleProcess === firstHost && second.browser == nil && !secondHost.isRunning
        }
        let bridge = CanvasBridge()
        sampleBridge = bridge
        showMonitor()
        await verify("same window switched to the isolated monitor canvas") {
            view.window == nil && bridge.view?.window === window
        }
        // The bundled demo supplies data in memory. Block all network loads as well.
        let policy = """
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:">
            """
        bridge.view?.loadHTMLString(String(html[..<start]) + policy + html[start...], baseURL: demo)
        await verify("offline monitor demo rendered") {
            guard bridge.ready, let canvas = bridge.view else { return false }
            return (try? await canvas.evaluateJavaScript("""
                window.demo === true && document.querySelector('#space').width > 0
                """)) as? Bool == true
        }
        showTeam()
        await verify("same workbench and draft restored after returning from monitor") {
            guard bridge.view == nil, session.browser === browser, view.window === window else { return false }
            return (try? await view.evaluateJavaScript("""
                document.querySelector('#modal[open] input:not([type=hidden]), #modal[open] textarea')?.value === 'RelayComb QA draft' &&
                document.querySelectorAll('.ticket').length === 2
                """)) as? Bool == true
        }
        NSApp.terminate(nil)
    }
}

@main struct Preview: App {
    @State private var monitoring = false
    @NSApplicationDelegateAdaptor(TeamTermination.self) private var termination
    var body: some Scene {
        Window("RelayComb Team", id: "workbench") { TeamWindow(termination: termination, monitoring: $monitoring) }
            .defaultSize(width: 1320, height: 840)
            .windowToolbarStyle(.unified)
            .commands {
                CommandGroup(after: .toolbar) {
                    Menu("工作台布局") {
                        Button("对话") { NotificationCenter.default.post(name: TeamCommand.layout, object: false) }
                        Button("经典") { NotificationCenter.default.post(name: TeamCommand.layout, object: true) }
                    }.disabled(monitoring)
                }
                CommandMenu("RelayComb") {
                    Button("工作台") { monitoring = false }.keyboardShortcut(TeamCommand.team.key)
                    Button("监控") { monitoring = true }.keyboardShortcut(TeamCommand.monitor.key)
                    Divider()
                    Button("在正式版打开监控与设备连接…") {
                        let app = URL.applicationSupportDirectory
                            .appending(path: "RelayComb/Stable/RelayComb.app")
                        let target = Bundle(url: app)?.bundleIdentifier == "app.relaycomb.macos"
                            ? app : NSWorkspace.shared.urlForApplication(withBundleIdentifier: "app.relaycomb.macos")
                        guard let target else {
                            let alert = NSAlert()
                            alert.messageText = "未找到 RelayComb 正式版"
                            alert.informativeText = "按 ⌘2 使用本窗口的监控。此菜单项用于启动另行安装的正式版。"
                            alert.runModal()
                            return
                        }
                        NSWorkspace.shared.openApplication(at: target, configuration: .init()) { _, error in
                            if let error { DispatchQueue.main.async { NSApp.presentError(error) } }
                        }
                    }
                    .disabled(checkingSample)
                    .keyboardShortcut("2", modifiers: [.command, .shift])
                }
            }
    }
}
