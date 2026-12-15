import Foundation

/// The demo mode's "server": answers the web UI's API requests from a
/// library of sample notes held in memory, so the app can be tried (and
/// reviewed) without a Nextcloud server. Nothing leaves the device and
/// nothing is kept: leaving the demo, or quitting the app, resets it.
///
/// The library is `Resources/demo/demo-<language>.json`, written by
/// tools/demo-data. The paths and JSON shapes below mirror the server's
/// own API (nextcloud-app/appinfo/routes.php), so the web UI runs
/// unchanged; only live sync is absent (see web/src/collab/provider.ts).
final class DemoBackend: @unchecked Sendable {
    /// Never contacted - the host every demo request would go to.
    static let server = URL(string: "https://demo.invalid")!
    static let account = Account(server: server, loginName: "demo", appPassword: "")

    struct Response {
        var status = 200
        var headers: [String: String] = ["Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"]
        var body = Data()
    }

    private struct Note {
        var fileId: Int
        var title: String
        var excerpt: String
        var folder: String
        var pinned: Bool
        var updatedAt: Int
        var content: Any
        var crdtBase64: String?
    }

    private struct Asset {
        var mimeType: String
        var data: Data
    }

    private let lock = NSLock()
    private var notebooks: [String] = ["/Notes"]
    private var notes: [Int: Note] = [:]
    private var assets: [String: Asset] = [:]
    private var nextFileId = 2001
    private var nextAsset = 1

    private static let api = "/ocs/v2.php/apps/nextnotes/api/v1"

    init(language: String = AppLanguage.current, bundle: Bundle = .main) {
        let name = language.hasPrefix("de") ? "demo-de" : "demo-en"
        guard let url = bundle.url(forResource: name, withExtension: "json", subdirectory: "demo") ?? bundle.url(forResource: name, withExtension: "json"),
              let data = try? Data(contentsOf: url) else { return }
        load(data)
    }

    init(library: Data) {
        load(library)
    }

    private func load(_ data: Data) {
        guard let library = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        let now = Int(Date().timeIntervalSince1970)
        notebooks = (library["notebooks"] as? [[String: Any]] ?? []).compactMap { $0["path"] as? String }
        if !notebooks.contains("/Notes") { notebooks.insert("/Notes", at: 0) }
        for entry in library["notes"] as? [[String: Any]] ?? [] {
            guard let fileId = entry["fileId"] as? Int else { continue }
            notes[fileId] = Note(
                fileId: fileId,
                title: entry["title"] as? String ?? "Untitled note",
                excerpt: entry["excerpt"] as? String ?? "",
                folder: entry["folder"] as? String ?? "/Notes",
                pinned: entry["pinned"] as? Bool ?? false,
                updatedAt: now - (entry["ageSeconds"] as? Int ?? 0),
                content: entry["content"] ?? Self.emptyDocument,
                crdtBase64: entry["crdtBase64"] as? String
            )
        }
        for entry in library["assets"] as? [[String: Any]] ?? [] {
            guard let fileId = entry["fileId"] as? Int, let kind = entry["kind"] as? String, let assetId = entry["assetId"] as? String,
                  let data = (entry["base64"] as? String).flatMap({ Data(base64Encoded: $0) }) else { continue }
            assets[Self.assetKey(fileId, kind, assetId)] = Asset(mimeType: entry["mimeType"] as? String ?? "application/octet-stream", data: data)
        }
    }

    private static let emptyDocument: [String: Any] = ["type": "doc", "content": [["type": "paragraph"]]]

    private static func assetKey(_ fileId: Int, _ kind: String, _ assetId: String) -> String {
        "\(fileId)/\(kind)/\(assetId)"
    }

    // MARK: Requests

    /// Answers a request for `path` (as the page asked for it, without the
    /// scheme and host) the way the server would.
    func respond(method: String, path: String, query: String?, contentType: String?, body: Data?) -> Response {
        lock.lock()
        defer { lock.unlock() }
        guard path.hasPrefix(Self.api) else { return Self.error(404, "not found") }
        let parts = path.dropFirst(Self.api.count).split(separator: "/").map { String($0).removingPercentEncoding ?? String($0) }
        let form = Self.form(body, contentType: contentType)
        let queryItems = Self.urlEncoded(query ?? "")

        switch (method, parts.first, parts.count) {
        case ("GET", "notes", 1):
            return Self.ok(notes.values.sorted { $0.updatedAt > $1.updatedAt }.map(summary))
        case ("POST", "notes", 1):
            return createNote(form)
        case ("GET", "notes", 2) where parts[1] == "shared-with-me":
            return Self.ok([Any]())
        case ("GET", "notebooks", 1):
            return Self.ok(notebooks.map(notebook))
        case ("POST", "notebooks", 1):
            return createNotebook(name: form["name"] ?? "", parent: form["parent"] ?? "/Notes")
        case ("PUT", "notebooks", 2) where parts[1] == "rename":
            let path = form["path"] ?? ""
            return relocateNotebook(path, to: Self.parent(of: path) + "/" + Self.clean(form["newName"] ?? ""))
        case ("PUT", "notebooks", 2) where parts[1] == "move":
            let path = form["path"] ?? ""
            return relocateNotebook(path, to: (form["parent"] ?? "/Notes") + "/" + Self.name(of: path))
        case ("DELETE", "notebooks", 1):
            return deleteNotebook(queryItems["path"] ?? "")
        default:
            break
        }

        guard parts.first == "notes", parts.count >= 2, let fileId = Int(parts[1]), var note = notes[fileId] else {
            return Self.error(404, "not found")
        }
        switch (method, parts.count, parts.count > 2 ? parts[2] : "") {
        case ("GET", 2, _):
            return Self.ok(["fileId": fileId, "content": note.content, "meta": [String: Any]()])
        case ("DELETE", 2, _):
            notes[fileId] = nil
            assets = assets.filter { !$0.key.hasPrefix("\(fileId)/") }
            return Self.ok([Any]())
        case ("GET", 3, "state"):
            return Self.ok(["fileId": fileId, "crdtBase64": note.crdtBase64 as Any? ?? NSNull(), "updatedAt": note.updatedAt])
        case ("PUT", 3, "pin"):
            note.pinned = ["1", "true"].contains(form["pinned"] ?? "")
            notes[fileId] = note
            return Self.ok(["fileId": fileId, "pinned": note.pinned])
        case ("PUT", 3, "move"):
            guard let folder = form["folder"], notebooks.contains(folder) else { return Self.error(400, "invalid folder") }
            note.folder = folder
            notes[fileId] = note
            return Self.ok(["fileId": fileId, "folder": folder])
        case ("PUT", 3, "demo-summary"):
            // Only the demo has this: without a sync server nothing derives
            // the title and preview from an edited note, so the page says
            // what they are now (web/src/demo.ts).
            note.title = form["title"].flatMap { $0.isEmpty ? nil : $0 } ?? "Untitled note"
            note.excerpt = form["excerpt"] ?? ""
            note.updatedAt = Int(Date().timeIntervalSince1970)
            notes[fileId] = note
            return Self.ok(summary(note))
        case ("POST", 3, "collab-token"):
            return Self.ok(["token": "demo", "permission": "write"])
        case ("POST", 3, "assets"):
            return storeUpload(fileId: fileId, contentType: contentType, body: body)
        case ("GET", 5, "assets"):
            guard let asset = assets[Self.assetKey(fileId, parts[3], parts[4])] else { return Self.error(404, "not found") }
            return Response(headers: ["Content-Type": asset.mimeType, "Cache-Control": "no-store"], body: asset.data)
        default:
            return Self.error(404, "not found")
        }
    }

    /// An image, drawing or attachment of a demo note, for opening it
    /// outside the page (Quick Look).
    func assetData(path: String) -> Data? {
        let response = respond(method: "GET", path: path, query: nil, contentType: nil, body: nil)
        return response.status == 200 ? response.body : nil
    }

    // MARK: Notes

    private func summary(_ note: Note) -> [String: Any] {
        [
            "id": note.fileId, "fileId": note.fileId, "title": note.title, "excerpt": note.excerpt, "pinned": note.pinned,
            "color": NSNull(), "folder": note.folder, "hasCollab": note.crdtBase64 != nil, "sortOrder": 0, "updatedAt": note.updatedAt,
        ]
    }

    private func createNote(_ form: [String: String]) -> Response {
        let folder = form["path"] ?? "/Notes"
        guard notebooks.contains(folder) else { return Self.error(400, "invalid path") }
        let fileId = nextFileId
        nextFileId += 1
        var note = Note(fileId: fileId, title: form["title"] ?? "Untitled note", excerpt: "", folder: folder, pinned: false,
                        updatedAt: Int(Date().timeIntervalSince1970), content: Self.emptyDocument, crdtBase64: nil)
        // A note written before the request went out arrives with its document.
        if let json = form["contentJson"]?.data(using: .utf8), let content = try? JSONSerialization.jsonObject(with: json), let crdt = form["crdtBase64"] {
            note.content = content
            note.crdtBase64 = crdt
        }
        notes[fileId] = note
        return Self.ok(summary(note), status: 201)
    }

    // MARK: Notebooks

    private func notebook(_ path: String) -> [String: Any] {
        ["name": Self.name(of: path), "path": path, "parent": path == "/Notes" ? NSNull() : Self.parent(of: path) as Any]
    }

    private static func name(of path: String) -> String { String(path.split(separator: "/").last ?? "") }
    private static func parent(of path: String) -> String { String(path[..<(path.lastIndex(of: "/") ?? path.startIndex)]) }
    private static func clean(_ name: String) -> String {
        name.replacingOccurrences(of: "/", with: "").replacingOccurrences(of: "\\", with: "").trimmingCharacters(in: .whitespaces)
    }

    private func createNotebook(name: String, parent: String) -> Response {
        let name = Self.clean(name)
        guard !name.isEmpty, notebooks.contains(parent) else { return Self.error(400, "invalid notebook") }
        let path = parent + "/" + name
        guard !notebooks.contains(path) else { return Self.error(409, "exists") }
        // After its parent's last descendant: parents come before children.
        let index = (notebooks.lastIndex { $0 == parent || $0.hasPrefix(parent + "/") } ?? notebooks.count - 1) + 1
        notebooks.insert(path, at: index)
        return Self.ok(notebook(path), status: 201)
    }

    private func relocateNotebook(_ path: String, to target: String) -> Response {
        let targetParent = Self.parent(of: target)
        guard path != "/Notes", notebooks.contains(path), !Self.name(of: target).isEmpty, notebooks.contains(targetParent),
              targetParent != path, !targetParent.hasPrefix(path + "/") else { return Self.error(400, "invalid notebook") }
        guard target == path || !notebooks.contains(target) else { return Self.error(409, "exists") }
        let moved = { (old: String) -> String in old == path ? target : old.hasPrefix(path + "/") ? target + old.dropFirst(path.count) : old }
        let subtree = notebooks.filter { $0 == path || $0.hasPrefix(path + "/") }.map(moved)
        notebooks.removeAll { $0 == path || $0.hasPrefix(path + "/") }
        let index = (notebooks.lastIndex { $0 == targetParent || $0.hasPrefix(targetParent + "/") } ?? notebooks.count - 1) + 1
        notebooks.insert(contentsOf: subtree, at: index)
        for (id, note) in notes {
            notes[id]?.folder = moved(note.folder)
        }
        return Self.ok(notebook(target))
    }

    private func deleteNotebook(_ path: String) -> Response {
        guard path != "/Notes", notebooks.contains(path) else { return Self.error(400, "invalid notebook") }
        notebooks.removeAll { $0 == path || $0.hasPrefix(path + "/") }
        for (id, note) in notes where note.folder == path || note.folder.hasPrefix(path + "/") {
            notes[id] = nil
        }
        return Self.ok([Any]())
    }

    // MARK: Uploads

    private func storeUpload(fileId: Int, contentType: String?, body: Data?) -> Response {
        guard let body, let contentType, let upload = Self.multipart(body, contentType: contentType), let file = upload.file else {
            return Self.error(400, "no file uploaded")
        }
        let kind = ["asset", "shapes", "attachment"].contains(upload.kind) ? upload.kind : "asset"
        let number = String(format: "%08x", nextAsset)
        nextAsset += 1
        let ext = (file.filename as NSString).pathExtension
        let assetId: String
        switch kind {
        case "attachment": assetId = "\(number)-\(Self.clean(file.filename))"
        case "shapes": assetId = "\(number).json"
        default: assetId = ext.isEmpty ? number : "\(number).\(ext)"
        }
        assets[Self.assetKey(fileId, kind, assetId)] = Asset(mimeType: file.mimeType, data: file.data)
        let encoded = assetId.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~"))) ?? assetId
        return Self.ok(["assetId": assetId, "kind": kind, "url": "\(Self.api)/notes/\(fileId)/assets/\(kind)/\(encoded)"], status: 201)
    }

    struct Upload {
        var kind = "asset"
        var file: (filename: String, mimeType: String, data: Data)?
    }

    /// The two parts of the page's upload (assetsApi.ts): "file" and "kind".
    static func multipart(_ body: Data, contentType: String) -> Upload? {
        guard let boundary = contentType.components(separatedBy: "boundary=").dropFirst().first?.trimmingCharacters(in: CharacterSet(charactersIn: "\" ")) else { return nil }
        let delimiter = Data("--\(boundary)".utf8)
        let headerEnd = Data("\r\n\r\n".utf8)
        var upload = Upload()
        var position = body.startIndex
        while let start = body.range(of: delimiter, in: position..<body.endIndex) {
            guard let next = body.range(of: delimiter, in: start.upperBound..<body.endIndex) else { break }
            position = next.lowerBound
            let part = body[start.upperBound..<next.lowerBound]
            guard let split = part.range(of: headerEnd) else { continue }
            let headers = String(decoding: part[part.startIndex..<split.lowerBound], as: UTF8.self)
            // Without the line break that ends the part.
            let content = part[split.upperBound..<max(split.upperBound, part.endIndex - 2)]
            if headers.contains("name=\"kind\"") {
                upload.kind = String(decoding: content, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            } else if headers.contains("name=\"file\"") {
                let filename = headers.firstMatch(of: #/filename="([^"]*)"/#).map { String($0.1) } ?? "file"
                let mimeType = headers.firstMatch(of: #/(?i)content-type:\s*([^\r\n]+)/#).map { String($0.1) } ?? "application/octet-stream"
                upload.file = (filename.removingPercentEncoding ?? filename, mimeType, Data(content))
            }
        }
        return upload
    }

    // MARK: Helpers

    private static func ok(_ data: Any, status: Int = 200) -> Response {
        let envelope: [String: Any] = ["ocs": ["meta": ["status": "ok", "statuscode": status, "message": "OK"], "data": data]]
        return Response(status: status, body: (try? JSONSerialization.data(withJSONObject: envelope)) ?? Data())
    }

    private static func error(_ status: Int, _ message: String) -> Response {
        let envelope: [String: Any] = ["ocs": ["meta": ["status": "failure", "statuscode": status, "message": message], "data": ["message": message]]]
        return Response(status: status, body: (try? JSONSerialization.data(withJSONObject: envelope)) ?? Data())
    }

    private static func form(_ body: Data?, contentType: String?) -> [String: String] {
        guard let body, !(contentType ?? "").lowercased().hasPrefix("multipart/") else { return [:] }
        return urlEncoded(String(decoding: body, as: UTF8.self))
    }

    static func urlEncoded(_ string: String) -> [String: String] {
        var result: [String: String] = [:]
        for pair in string.split(separator: "&") {
            let parts = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            let decode = { (value: Substring) in value.replacingOccurrences(of: "+", with: " ").removingPercentEncoding ?? String(value) }
            result[decode(parts[0])] = parts.count > 1 ? decode(parts[1]) : ""
        }
        return result
    }
}
