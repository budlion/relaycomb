import Foundation
import CryptoKit

/// A mobile grant belongs to one host key and one loopback HTTP origin.
/// The invitation code and web bearer never enter a saved endpoint.
struct TeamEndpoint: Codable, Equatable {
    let host: String
    let ssh: Int
    let project: Int
    let pin: String

    var origin: URL { URL(string: "http://127.0.0.1:\(project)/")! }

    static func encode(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    static func validToken(_ text: String) -> Bool {
        guard text.utf8.count == 43,
              let bytes = Data(base64Encoded: text.replacingOccurrences(of: "-", with: "+")
                .replacingOccurrences(of: "_", with: "/") + "=") else { return false }
        return bytes.count == 32 && encode(bytes) == text
    }

    static func invitation(_ raw: String) -> (TeamEndpoint, String)? {
        guard raw.utf8.count < 256 else { return nil }
        let f = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        guard f.count == 7, f[0] == "relaycomb-mobile", f[1] == "1",
              let port = Int(f[3]), String(port) == f[3],
              let project = Int(f[4]), String(project) == f[4], validToken(f[6]) else { return nil }
        let endpoint = TeamEndpoint(host: f[2], ssh: port, project: project, pin: f[5])
        return endpoint.valid ? (endpoint, f[6]) : nil
    }

    var valid: Bool {
        let fields = host.split(separator: ".", omittingEmptySubsequences: false)
        guard fields.count == 4, fields.allSatisfy({ part in
            guard let n = UInt8(part) else { return false }
            return String(n) == part
        }), let a = Int(fields[0]), let b = Int(fields[1]) else { return false }
        let lan = a == 10 || (a == 192 && b == 168) || (a == 172 && (16...31).contains(b))
        return lan && (1024...65535).contains(ssh) && (1024...65535).contains(project) && Self.validToken(pin)
    }

    func matches(_ openSSHKey: String) -> Bool {
        let parts = openSSHKey.split(separator: " ")
        guard parts.count >= 2, parts[0] == "ecdsa-sha2-nistp256",
              let bytes = Data(base64Encoded: String(parts[1])) else { return false }
        return TeamEndpoint.encode(Data(SHA256.hash(data: bytes))) == pin
    }
}

/// Failed Keychain changes leave the previous grant and its draft intact.
enum TeamPairingChange {
    static func commit(_ update: () -> Bool, clearJournal: () -> Void) -> Bool {
        guard update() else { return false }
        clearJournal()
        return true
    }
}

/// Local-only encrypted snapshot, bound to this device's grant and SSH host.
/// The directory is excluded from backups. File protection also gates reads while locked.
struct TeamJournalFile {
    static let limit = 256 * 1024
    private let key: SymmetricKey
    private let folder: URL
    private var file: URL { folder.appendingPathComponent("snapshot") }

    init(endpoint: TeamEndpoint, device: String, root: URL = .applicationSupportDirectory) {
        folder = root.appendingPathComponent("TeamJournal", isDirectory: true)
        key = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: Data(device.utf8)),
                                    salt: Data(endpoint.pin.utf8),
                                    info: Data("RelayComb mobile journal v1 / \(endpoint.project)".utf8),
                                    outputByteCount: 32)
    }

    func write(_ text: String) throws {
        guard text.utf8.count <= Self.limit else { throw CocoaError(.fileWriteOutOfSpace) }
        let data = try AES.GCM.seal(Data(text.utf8), using: key)
        guard let sealed = data.combined else { throw CocoaError(.fileWriteUnknown) }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var location = folder
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try location.setResourceValues(values)
        #if os(macOS)
        // Host-only CLI tests cannot apply the iOS Data Protection class.
        try sealed.write(to: file, options: .atomic)
        #else
        try sealed.write(to: file, options: [.atomic, .completeFileProtection])
        #endif
    }

    func read() throws -> String? {
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }
        let box = try AES.GCM.SealedBox(combined: Data(contentsOf: file))
        return String(decoding: try AES.GCM.open(box, using: key), as: UTF8.self)
    }

    static func clear(root: URL = .applicationSupportDirectory) {
        try? FileManager.default.removeItem(at: root.appendingPathComponent("TeamJournal/snapshot"))
    }
}
