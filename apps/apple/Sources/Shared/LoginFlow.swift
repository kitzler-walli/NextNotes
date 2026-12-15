import Foundation

/// Nextcloud Login Flow v2: the user signs in on the server's own login
/// page (in the system browser sheet), the app polls until the server
/// hands out an app password. See
/// https://docs.nextcloud.com/server/latest/developer_manual/client_apis/LoginFlow/
struct LoginFlowV2 {
    struct Start: Decodable, Equatable {
        struct Poll: Decodable, Equatable {
            let token: String
            let endpoint: URL
        }
        let poll: Poll
        let login: URL
    }

    struct Credentials: Decodable, Equatable {
        let server: URL
        let loginName: String
        let appPassword: String
    }

    enum LoginError: LocalizedError {
        case invalidServer
        case notNextcloud
        case timedOut

        var errorDescription: String? {
            switch self {
            case .invalidServer: return String(localized: "That doesn't look like a server address.")
            case .notNextcloud: return String(localized: "No Nextcloud server was found at that address.")
            case .timedOut: return String(localized: "The sign-in wasn't completed in time. Please try again.")
            }
        }
    }

    let session: URLSession
    let userAgent: String

    /// Accepts "cloud.example.com", "https://cloud.example.com/", or a
    /// server in a subdirectory ("https://example.com/nextcloud").
    static func normalizeServer(_ input: String) -> URL? {
        var text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        if !text.contains("://") {
            text = "https://" + text
        }
        while text.hasSuffix("/") {
            text.removeLast()
        }
        for suffix in ["/index.php", "/login"] where text.hasSuffix(suffix) {
            text.removeLast(suffix.count)
        }
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme), url.host != nil else {
            return nil
        }
        return url
    }

    func start(server: URL) async throws -> Start {
        var request = URLRequest(url: server.appendingPathComponent("index.php/login/v2"))
        request.httpMethod = "POST"
        request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        let (data, response) = try await session.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200, let start = try? JSONDecoder().decode(Start.self, from: data) else {
            throw LoginError.notNextcloud
        }
        return start
    }

    /// Polls until the user has granted access; 404 means "not yet".
    func waitForCredentials(_ start: Start, interval: Duration = .seconds(1), timeout: Duration = .seconds(20 * 60)) async throws -> Credentials {
        let deadline = ContinuousClock.now + timeout
        while ContinuousClock.now < deadline {
            try Task.checkCancellation()
            var request = URLRequest(url: start.poll.endpoint)
            request.httpMethod = "POST"
            request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
            request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
            request.httpBody = "token=\(start.poll.token)".data(using: .utf8)
            if let (data, response) = try? await session.data(for: request),
               (response as? HTTPURLResponse)?.statusCode == 200,
               let credentials = try? JSONDecoder().decode(Credentials.self, from: data) {
                return credentials
            }
            try await Task.sleep(for: interval)
        }
        throw LoginError.timedOut
    }
}
