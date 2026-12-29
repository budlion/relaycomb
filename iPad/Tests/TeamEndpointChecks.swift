import CryptoKit
import Foundation

@main struct TeamEndpointChecks {
    static func main() throws {
        let wire = Data("synthetic public key".utf8)
        let hostKey = "ecdsa-sha2-nistp256 " + wire.base64EncodedString()
        let pin = TeamEndpoint.encode(Data(SHA256.hash(data: wire)))
        let code = TeamEndpoint.encode(Data(repeating: 255, count: 32))
        func qr(_ ip: String, ssh: String = "1024", project: String = "65535") -> String {
            "relaycomb-mobile:1:\(ip):\(ssh):\(project):\(pin):\(code)"
        }
        for ip in ["192.168.1.2", "10.7.2.31", "172.16.0.1", "172.31.0.1"] {
            let (host, grant) = TeamEndpoint.invitation(qr(ip))!
            precondition(host.matches(hostKey) && grant == code)
            precondition(!host.matches(hostKey.replacingOccurrences(of: "nistp256", with: "nistp384")))
            precondition(!host.matches("ecdsa-sha2-nistp256 Zm9v"))
            precondition(host.origin.absoluteString == "http://127.0.0.1:65535/")
            let stored = try JSONEncoder().encode(host)
            precondition(!String(decoding: stored, as: UTF8.self).contains(code))
        }
        for ip in ["::1", "127.0.0.1", "192.168.01.1", "10.1.2.256", "10.3.4.5/", "172.15.0.1", "172.32.0.1", "example.org"] {
            precondition(TeamEndpoint.invitation(qr(ip)) == nil)
        }
        let ip = "10.0.0.2"
        for invalid in [qr(ip, ssh: "22"), qr(ip, project: "65536"), qr(ip) + ":extra",
                        qr(ip).replacingOccurrences(of: pin, with: "x"), String(qr(ip).dropLast()) + "!"] {
            precondition(TeamEndpoint.invitation(invalid) == nil)
        }
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: temp) }
        let endpoint = TeamEndpoint.invitation(qr(ip))!.0
        let journal = TeamJournalFile(endpoint: endpoint, device: code, root: temp)
        let draft = "本机草稿🖋"
        try journal.write(draft)
        let read = try TeamJournalFile(endpoint: endpoint, device: code, root: temp).read()
        precondition(read == draft)
        let raw = try Data(contentsOf: temp.appendingPathComponent("TeamJournal/snapshot"))
        precondition(raw.range(of: Data(draft.utf8)) == nil)
        let otherDevice = TeamJournalFile(endpoint: endpoint, device: "another", root: temp)
        precondition((try? otherDevice.read()) == nil)
        var otherProject = endpoint.project
        otherProject -= 1
        let other = TeamEndpoint.invitation(qr(ip,project:String(otherProject)))!.0
        precondition((try? TeamJournalFile(endpoint: other, device: code, root: temp).read()) == nil)
        try journal.write(String(repeating: "a", count: 256 * 1024))
        precondition((try? journal.write(String(repeating: "文", count: 90000))) == nil)
        let retained = try journal.read()
        precondition(retained?.count == 256 * 1024)
        let clear = { TeamJournalFile.clear(root: temp) }
        precondition(!TeamPairingChange.commit({ false }, clearJournal: clear))
        let afterFailure = try journal.read()
        precondition(afterFailure == retained)
        precondition(TeamPairingChange.commit({ true }, clearJournal: clear))
        let cleared = try journal.read()
        precondition(cleared == nil)
        print("Encrypted draft restore, device/project isolation, UTF-8 bound and removal passed")
        print("Team private endpoint, host identity and credential isolation checks passed")
    }
}
