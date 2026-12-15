import Foundation

/// What the web UI needs from the server before it starts (GET
/// /apps/nextnotes/api/v1/config) - cached so the app also starts offline.
struct ClientConfig: Codable, Equatable {
    struct User: Codable, Equatable {
        let uid: String
        let displayName: String
    }
    let collabWsUrl: String
    let user: User
    /// False while the server's administrator hasn't set NextNotes up yet
    /// (no sync server). Nil from servers older than 1.0.
    var configured: Bool? = nil
}

/// Why the app can't start on a server that was reached and accepted the sign-in.
enum ServerProblem: Error, Equatable {
    /// The server has no NextNotes app (or it is disabled).
    case notInstalled
    /// NextNotes is installed, but its sync server isn't configured.
    case notSetUp
}

struct ServerAPI {
    let account: Account
    let session: URLSession

    func fetchConfig() async throws -> ClientConfig {
        var request = URLRequest(url: account.server.appendingPathComponent("ocs/v2.php/apps/nextnotes/api/v1/config"))
        request.url = URL(string: request.url!.absoluteString + "?format=json")
        authorize(&request)
        let (data, response) = try await session.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 404 {
            // Nextcloud answered, but has no such app route.
            throw ServerProblem.notInstalled
        }
        guard status == 200 else {
            throw URLError(status == 401 ? .userAuthenticationRequired : .badServerResponse)
        }
        struct Envelope: Decodable { struct OCS: Decodable { let data: ClientConfig }; let ocs: OCS }
        let config = try JSONDecoder().decode(Envelope.self, from: data).ocs.data
        if config.configured == false || config.collabWsUrl.isEmpty {
            throw ServerProblem.notSetUp
        }
        return config
    }

    /// Revokes this device's app password on the server (sign out).
    func revokeAppPassword() async {
        var request = URLRequest(url: account.server.appendingPathComponent("ocs/v2.php/core/apppassword"))
        request.httpMethod = "DELETE"
        authorize(&request)
        _ = try? await session.data(for: request)
    }

    private func authorize(_ request: inout URLRequest) {
        request.setValue(account.basicAuthorization, forHTTPHeaderField: "Authorization")
        request.setValue("true", forHTTPHeaderField: "OCS-APIRequest")
    }
}

extension ServerAPI {
    struct Notebook: Decodable, Hashable {
        static let rootPath = "/Notes"

        let name: String
        let path: String
        /// The containing notebook; nil for the default "/Notes" root.
        var parent: String?

        /// Notebooks nest. Returns them depth-first, siblings by name, with
        /// each one's indentation level: the default notebook first, and its
        /// direct children beside it at level 0 - the same tree the web
        /// sidebar shows (see notebookTree() in web/src/app/model.ts).
        static func tree(_ notebooks: [Notebook]) -> [(notebook: Notebook, depth: Int)] {
            let known = Set(notebooks.map(\.path))
            var children: [String: [Notebook]] = [:]
            for notebook in notebooks where notebook.path != rootPath {
                let parent = notebook.parent.flatMap { known.contains($0) ? $0 : nil } ?? rootPath
                children[parent, default: []].append(notebook)
            }
            var rows: [(notebook: Notebook, depth: Int)] = notebooks.filter { $0.path == rootPath }.map { ($0, 0) }
            func visit(_ parent: String, _ depth: Int) {
                let siblings = (children[parent] ?? []).sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
                for notebook in siblings {
                    rows.append((notebook, depth))
                    visit(notebook.path, depth + 1)
                }
            }
            visit(rootPath, 0)
            return rows
        }
    }

    func notebooks() async throws -> [Notebook] {
        var request = URLRequest(url: URL(string: account.server.absoluteString.trimmingSuffix("/") + "/ocs/v2.php/apps/nextnotes/api/v1/notebooks?format=json")!)
        request.setValue(account.basicAuthorization, forHTTPHeaderField: "Authorization")
        request.setValue("true", forHTTPHeaderField: "OCS-APIRequest")
        let (data, _) = try await session.data(for: request)
        struct Envelope: Decodable { struct OCS: Decodable { let data: [Notebook] }; let ocs: OCS }
        return try JSONDecoder().decode(Envelope.self, from: data).ocs.data
    }
}
