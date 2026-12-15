import ImageIO
import SwiftUI
import UniformTypeIdentifiers

/// The share sheet UI: shows what's being shared, lets the text be edited
/// and a notebook be picked, then saves it as a new note.
struct ShareView: View {
    @StateObject var model: ShareModel

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Button("Cancel", role: .cancel) { model.cancel() }
                Spacer()
                Text("NextNotes").font(.headline)
                Spacer()
                Button("Save") { Task { await model.save() } }
                    .fontWeight(.semibold)
                    .disabled(!model.canSave)
                    .keyboardShortcut(.defaultAction)
            }
            if model.loading {
                ProgressView().frame(maxWidth: .infinity)
            } else if let message = model.message {
                Label(message, systemImage: model.messageIsError ? "exclamationmark.triangle" : "checkmark.circle")
                    .foregroundStyle(model.messageIsError ? .red : .secondary)
            }
            TextEditor(text: $model.text)
                .font(.body)
                .frame(minHeight: 110)
                .overlay(RoundedRectangle(cornerRadius: 8).stroke(.quaternary))
            if !model.url.isEmpty {
                Label(model.url, systemImage: "link").lineLimit(1).font(.callout).foregroundStyle(.secondary)
            }
            if !model.files.isEmpty {
                Label(model.filesSummary, systemImage: "paperclip").font(.callout).foregroundStyle(.secondary)
            }
            if !model.notebooks.isEmpty {
                Picker("Notebook", selection: $model.notebookPath) {
                    ForEach(ServerAPI.Notebook.tree(model.notebooks), id: \.notebook.path) { row in
                        // Pickers render plain text only - indent sub-notebooks
                        // with spaces to show the tree.
                        Text(String(repeating: "\u{2003}", count: row.depth) + row.notebook.name).tag(row.notebook.path)
                    }
                }
            }
        }
        .padding()
        .disabled(model.saving)
        .task { await model.load() }
    }
}

@MainActor
final class ShareModel: ObservableObject {
    @Published var text = ""
    @Published var url = ""
    @Published var files: [(file: SharedContent.File, data: Data)] = []
    @Published var notebooks: [ServerAPI.Notebook] = []
    @Published var notebookPath = "/Notes"
    @Published var loading = true
    @Published var saving = false
    @Published var message: String?
    @Published var messageIsError = false

    private let items: [NSItemProvider]
    private let finish: (_ cancelled: Bool) -> Void
    private let account = AccountStore().load()
    /// The Mac extension hands shares to the app (see ShareViewController).
    let viaInboxOnly: Bool

    init(items: [NSItemProvider], viaInboxOnly: Bool, finish: @escaping (_ cancelled: Bool) -> Void) {
        self.items = items
        self.viaInboxOnly = viaInboxOnly
        self.finish = finish
    }

    var canSave: Bool {
        !loading && !saving && (account != nil || viaInboxOnly) && (!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !url.isEmpty || !files.isEmpty)
    }

    var filesSummary: String {
        let images = files.filter { $0.file.mimeType.hasPrefix("image/") }.count
        let others = files.count - images
        // Singular and plural come from the string catalog.
        return [images > 0 ? String(localized: "\(images) images") : nil, others > 0 ? String(localized: "\(others) files") : nil]
            .compactMap { $0 }.joined(separator: ", ")
    }

    func load() async {
        defer { loading = false }
        if account == nil && !viaInboxOnly {
            message = String(localized: "Open NextNotes and sign in first.")
            messageIsError = true
        }
        for provider in items {
            await read(provider)
        }
        if let account, !viaInboxOnly {
            notebooks = (try? await ServerAPI(account: account, session: .shared).notebooks()) ?? []
        }
    }

    private func read(_ provider: NSItemProvider) async {
        if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier), !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier),
           let url = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL {
            self.url = url.absoluteString
            return
        }
        if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier), !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier),
           let string = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
            text += (text.isEmpty ? "" : "\n") + string
            return
        }
        // Images and other files: the file itself, with its name and type.
        guard let identifier = provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .data) == true }),
              let type = UTType(identifier) else { return }
        let loaded: (Data, String)? = await withCheckedContinuation { continuation in
            _ = provider.loadFileRepresentation(forTypeIdentifier: identifier) { fileURL, _ in
                guard let fileURL, let data = try? Data(contentsOf: fileURL) else {
                    continuation.resume(returning: nil)
                    return
                }
                continuation.resume(returning: (data, provider.suggestedName.map { $0 + "." + (type.preferredFilenameExtension ?? "") } ?? fileURL.lastPathComponent))
            }
        }
        guard var (data, filename) = loaded else { return }
        var mime = type.preferredMIMEType ?? "application/octet-stream"
        // Photos come as HEIC, which browsers can't show inline - convert
        // to JPEG so the note gets a real image.
        if type.conforms(to: .image), ![UTType.png, .jpeg, .gif, .webP].contains(where: { type.conforms(to: $0) }), let jpeg = Self.jpegData(from: data) {
            data = jpeg
            mime = "image/jpeg"
            filename = (filename as NSString).deletingPathExtension + ".jpg"
        }
        files.append((SharedContent.File(filename: filename, mimeType: mime, path: ""), data))
    }

    static func jpegData(from data: Data) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return nil }
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? output as Data : nil
    }

    func save() async {
        saving = true
        defer { saving = false }
        let content = SharedContent(text: text, url: url, notebookPath: notebookPath, files: files.map(\.file))
        if let account, !viaInboxOnly {
            do {
                try await ShareUploader(account: account).upload(content) { file in
                    files.first { $0.file.filename == file.filename }?.data ?? Data()
                }
                finish(false)
                return
            } catch let error as URLError where error.code == .userAuthenticationRequired {
                message = String(localized: "Your session has ended. Open NextNotes and sign in again.")
                messageIsError = true
                return
            } catch {
                // Offline or server unreachable: the app sends it later.
            }
        }
        do {
            try SharedInbox.store(content, files: files.map(\.data))
            message = viaInboxOnly ? String(localized: "Saved - it appears in NextNotes in a moment.") : String(localized: "You're offline - the note is created as soon as NextNotes is back online.")
            messageIsError = false
            SharedInbox.notifyApp()
            try? await Task.sleep(for: .seconds(1.2))
            finish(false)
        } catch {
            message = String(localized: "Couldn't save this note.")
            messageIsError = true
        }
    }

    func cancel() {
        finish(true)
    }
}
