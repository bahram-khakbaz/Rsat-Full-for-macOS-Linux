import AppKit
import WebKit
import Foundation

class Launcher: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandlerWithReply {
    var window: NSWindow!
    let status = NSTextField(labelWithString: "Starting Docker and RSAT…")
    let spinner = NSProgressIndicator()
    let retry = NSButton(title: "Retry", target: nil, action: nil)
    let logs = NSButton(title: "Open startup log", target: nil, action: nil)
    var web: WKWebView?
    var running = false
    var process: Process?
    var config: [String:String] = [:]
    let serial = SerialBridge()
    var downloads: [ObjectIdentifier:(temporary:URL,destination:URL)] = [:]

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let path = Bundle.main.url(forResource: "launcher", withExtension: "json"),
              let data = try? Data(contentsOf: path),
              let parsed = try? JSONSerialization.jsonObject(with: data) as? [String:String] else {
            NSApp.terminate(nil); return
        }
        config = parsed
        window = NSWindow(contentRect: NSRect(x: 0,y: 0,width: 1200,height: 800), styleMask: [.titled,.closable,.miniaturizable,.resizable], backing: .buffered, defer: false)
        window.title = "RSAT"
        window.minSize = NSSize(width: 800,height: 600)
        window.center()
        let view = window.contentView!
        status.alignment = .center
        status.frame = NSRect(x: 80,y: 430,width: 1040,height: 60)
        status.autoresizingMask = [.width,.minYMargin,.maxYMargin]
        status.font = NSFont.systemFont(ofSize: 18)
        view.addSubview(status)
        spinner.style = .spinning
        spinner.frame = NSRect(x: 580,y: 390,width: 40,height: 40)
        spinner.autoresizingMask = [.minXMargin,.maxXMargin,.minYMargin,.maxYMargin]
        view.addSubview(spinner)
        retry.target = self; retry.action = #selector(start)
        retry.frame = NSRect(x: 500,y: 330,width: 85,height: 32)
        retry.autoresizingMask = [.minXMargin,.maxXMargin,.minYMargin,.maxYMargin]
        view.addSubview(retry)
        logs.target = self; logs.action = #selector(openLog)
        logs.frame = NSRect(x: 595,y: 330,width: 160,height: 32)
        logs.autoresizingMask = [.minXMargin,.maxXMargin,.minYMargin,.maxYMargin]
        view.addSubview(logs)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        start()
    }

    @objc func start() {
        if running { return }
        running = true; retry.isHidden = true; logs.isHidden = true
        status.stringValue = "Starting Docker and RSAT… This may take a minute after restarting your Mac."
        spinner.startAnimation(nil)
        // An already-healthy installation needs no second Docker startup.
        var request = URLRequest(url:URL(string:"http://localhost:8080/api/health")!)
        request.timeoutInterval = 3
        URLSession.shared.dataTask(with:request) { data,response,_ in
            let info = data.flatMap { try? JSONSerialization.jsonObject(with:$0) as? [String:Any] }
            if (response as? HTTPURLResponse)?.statusCode == 200, info?["status"] as? String == "ok" {
                DispatchQueue.main.async { self.running = false; self.showPanel() }
            } else { DispatchQueue.main.async { self.startServices() } }
        }.resume()
    }

    func startServices() {
        guard let script = Bundle.main.path(forResource: "start-rsat", ofType: "sh"),
              let repo = config["repository"], let log = config["log"] else { fail("Launcher configuration is missing."); return }
        DispatchQueue.global(qos: .userInitiated).async {
            let task = Process()
            task.executableURL = URL(fileURLWithPath: "/bin/bash")
            task.arguments = [script, repo]
            try? FileManager.default.createDirectory(at: URL(fileURLWithPath: log).deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            FileManager.default.createFile(atPath: log, contents: Data(), attributes: [.posixPermissions: 0o600])
            guard let handle = FileHandle(forWritingAtPath: log) else {
                DispatchQueue.main.async { self.fail("Cannot create the startup log.") }; return
            }
            task.standardOutput = handle; task.standardError = handle
            DispatchQueue.main.async { self.process = task }
            do {
                try task.run(); task.waitUntilExit(); try? handle.close()
                DispatchQueue.main.async {
                    self.process = nil; self.running = false
                    if task.terminationStatus == 0 { self.showPanel() }
                    else { self.fail("RSAT could not start. Open the startup log and retry.") }
                }
            } catch {
                try? handle.close()
                DispatchQueue.main.async { self.fail("Unable to launch the installed RSAT services.") }
            }
        }
    }

    func fail(_ message: String) {
        running = false; spinner.stopAnimation(nil)
        status.stringValue = message; retry.isHidden = false; logs.isHidden = false
    }
    @objc func openLog() {
        if let path = config["log"] { NSWorkspace.shared.open(URL(fileURLWithPath: path)) }
    }
    @objc func reloadPanel() { web?.reload() }
    func showPanel() {
        spinner.stopAnimation(nil)
        status.isHidden = true; retry.isHidden = true; logs.isHidden = true
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "rsatSerial")
        let browser = WKWebView(frame: window.contentView!.bounds, configuration: configuration)
        browser.autoresizingMask = [.width,.height]
        browser.navigationDelegate = self
        browser.uiDelegate = self
        window.contentView!.addSubview(browser); web = browser
        serial.web = browser
        serial.window = window
        browser.load(URLRequest(url: URL(string: "http://localhost:8080/#users")!))
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        serial.handle(message, reply: replyHandler)
    }
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) { serial.close() }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { serial.close() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        webView.removeFromSuperview(); web = nil; status.isHidden = false
        fail("The local panel could not load. Retry to check its services.")
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard ["localhost","127.0.0.1"].contains(frame.securityOrigin.host), frame.securityOrigin.port == 8080 else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = !parameters.allowsDirectories
        panel.beginSheetModal(for:window) { result in completionHandler(result == .OK ? panel.urls : nil) }
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(navigationAction.shouldPerformDownload ? .download : .allow)
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(navigationResponse.canShowMIMEType ? .allow : .download)
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
        panel.canCreateDirectories = true
        panel.beginSheetModal(for:window) { result in
            guard result == .OK, let target = panel.url else { completionHandler(nil); return }
            let temporary = target.deletingLastPathComponent().appendingPathComponent(".rsat-download-" + UUID().uuidString + ".part")
            self.downloads[ObjectIdentifier(download)] = (temporary,target)
            completionHandler(temporary)
        }
    }
    func downloadDidFinish(_ download: WKDownload) {
        guard let item = downloads.removeValue(forKey:ObjectIdentifier(download)) else { return }
        do {
            if FileManager.default.fileExists(atPath:item.destination.path) {
                _ = try FileManager.default.replaceItemAt(item.destination, withItemAt:item.temporary)
            } else { try FileManager.default.moveItem(at:item.temporary,to:item.destination) }
        } catch {
            let alert = NSAlert(); alert.messageText = "Could not save the downloaded file"
            alert.informativeText = "The received data remains in a .rsat-download temporary file beside the selected destination. Check folder permissions and available disk space."
            alert.beginSheetModal(for:window)
        }
    }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let item = downloads.removeValue(forKey:ObjectIdentifier(download)) { try? FileManager.default.removeItem(at:item.temporary) }
        if (error as NSError).code != NSURLErrorCancelled {
            let alert = NSAlert(); alert.messageText = "Download did not complete"
            alert.informativeText = "The destination was not replaced. Retry the transfer after checking the connection."
            alert.beginSheetModal(for:window)
        }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) { serial.close(); process?.terminate() }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = Launcher()
let mainMenu = NSMenu(), appItem = NSMenuItem(), appMenu = NSMenu()
mainMenu.addItem(appItem); appItem.submenu = appMenu
appMenu.addItem(withTitle:"Reload Panel",action:#selector(Launcher.reloadPanel),keyEquivalent:"r").target = delegate
appMenu.addItem(withTitle:"Quit RSAT",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
let editItem = NSMenuItem(title:"Edit",action:nil,keyEquivalent:""), editMenu = NSMenu(title:"Edit")
for (title,action,key) in [("Cut",#selector(NSText.cut(_:)),"x"),("Copy",#selector(NSText.copy(_:)),"c"),("Paste",#selector(NSText.paste(_:)),"v"),("Select All",#selector(NSText.selectAll(_:)),"a")] { editMenu.addItem(withTitle:title,action:action,keyEquivalent:key) }
editItem.submenu = editMenu; mainMenu.addItem(editItem); app.mainMenu = mainMenu
app.delegate = delegate
app.run()

private final class SerialAuthorization: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

final class SerialBridge {
    typealias Reply = (Any?, String?) -> Void
    weak var web: WKWebView?
    weak var window: NSWindow?
    private var task: Process?
    private var input: FileHandle?
    private var output: FileHandle?
    private var buffered = Data()
    private var generation = UUID()
    private var identity: String?
    private var lease: Timer?
    private var busy = false
    private var selecting = false
    private lazy var auth = URLSession(configuration: .ephemeral, delegate: SerialAuthorization(), delegateQueue: nil)
    private let protocols = ["xmodem", "xmodem-1k", "ymodem", "zmodem"]

    private func ports() -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: "/dev")) ?? [])
            .filter { $0.hasPrefix("cu.") && !$0.hasPrefix("cu.Bluetooth") && $0 != "cu.debug-console" }
            .map { "/dev/" + $0 }.sorted()
    }

    private var trustedPage: Bool {
        guard let url = web?.url else { return false }
        return url.scheme == "http" && url.host == "localhost" && url.port == 8080 && url.path == "/"
    }

    private func authorized(_ token: String, _ completion: @escaping (String?) -> Void) {
        var request = URLRequest(url: URL(string: "http://localhost:8080/api/auth/me")!, timeoutInterval: 4)
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        auth.dataTask(with: request) { data, response, _ in
            var user: String?
            if (response as? HTTPURLResponse)?.statusCode == 200,
               let data, let account = (try? JSONSerialization.jsonObject(with: data)) as? [String: String],
               let role = account["role"], ["admin", "network"].contains(role) {
                user = account["username"]
            }
            let verified = user
            DispatchQueue.main.async { completion(verified) }
        }.resume()
    }

    func handle(_ message: WKScriptMessage, reply: @escaping Reply) {
        let frame = message.frameInfo
        guard message.webView === web, trustedPage, frame.isMainFrame,
              frame.securityOrigin.protocol == "http", frame.securityOrigin.host == "localhost",
              frame.securityOrigin.port == 8080, let args = message.body as? [String: Any],
              let action = args["action"] as? String else { reply(nil, "Untrusted console page."); return }
        if action == "version" { reply(1, nil); return }
        if action == "close" { close(); reply(true, nil); return }
        if action == "input" || action == "cancel" {
            guard identity != nil, task?.isRunning == true else { reply(nil, "Serial console is disconnected."); return }
            if action == "input" {
                guard !busy, let data = args["data"] as? String, data.utf8.count <= 24000,
                      Data(base64Encoded: data) != nil else { reply(nil, "Serial input is unavailable."); return }
                reply(write(["action": action, "data": data]), nil)
            } else {
                reply(write(["action": action]), nil)
            }
            return
        }
        guard let token = args["token"] as? String, !token.isEmpty, token.utf8.count < 8192 else {
            reply(nil, "Sign in to open the serial console."); return
        }
        let requested = generation
        authorized(token) { [weak self] user in
            guard let self, self.trustedPage, self.generation == requested else { reply(nil, "Console page changed."); return }
            guard let user else {
                if action == "check" { self.close(); self.emit(["type":"disconnected", "message":"Panel authorization expired."]) }
                reply(nil, "A valid network or administrator session is required."); return
            }
            switch action {
            case "ports": reply(self.ports(), nil)
            case "connect": self.choosePort(args, user: user, reply: reply)
            case "check":
                guard self.identity == user else { reply(nil, "Serial console is disconnected."); return }
                self.renewLease()
                reply(true, nil)
            case "transfer":
                guard self.identity == user else { reply(nil, "Serial console is disconnected."); return }
                self.renewLease()
                self.chooseFile(args, reply: reply)
            default: reply(nil, "Unknown console action.")
            }
        }
    }

    private func renewLease() {
        lease?.invalidate()
        lease = Timer.scheduledTimer(withTimeInterval: 45, repeats: false) { [weak self] _ in
            self?.close()
            self?.emit(["type":"disconnected", "message":"Panel session check timed out."])
        }
    }

    private func choosePort(_ args: [String: Any], user: String, reply: @escaping Reply) {
        guard !selecting, task == nil, let window, let port = args["port"] as? String, ports().contains(port),
              let baud = args["baud"] as? Int, [9600, 19200, 38400, 57600, 115200].contains(baud),
              let bits = args["bits"] as? Int, [7, 8].contains(bits),
              let stops = args["stops"] as? Int, [1, 2].contains(stops),
              let parity = args["parity"] as? String, ["none", "even", "odd"].contains(parity),
              let flow = args["flow"] as? String, ["none", "hardware", "software"].contains(flow) else {
            reply(nil, "Select an available serial port and valid settings."); return
        }
        let request = generation
        selecting = true
        let alert = NSAlert()
        alert.messageText = "Open serial console?"
        alert.informativeText = port + " at " + String(baud) + " baud"
        alert.addButton(withTitle: "Connect")
        alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { [weak self] response in
            guard let self, self.generation == request, self.trustedPage else { reply(nil, "Console page changed."); return }
            self.selecting = false
            guard response == .alertFirstButtonReturn else { reply(false, nil); return }
            self.open([port, String(baud), String(bits), parity, String(stops), flow], user: user, reply: reply)
        }
    }

    private func open(_ arguments: [String], user: String, reply: @escaping Reply) {
        guard let script = Bundle.main.path(forResource: "serial-console", ofType: "py") else {
            reply(nil, "The serial console helper is missing."); return
        }
        let next = Process()
        let toHelper = Pipe(), fromHelper = Pipe()
        next.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        next.arguments = ["-u", script] + arguments
        next.standardInput = toHelper
        next.standardOutput = fromHelper
        next.standardError = FileHandle.nullDevice
        let request = generation
        fromHelper.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.generation == request else { return }
                if data.isEmpty {
                    self.close()
                    self.emit(["type":"disconnected"])
                    return
                }
                self.consume(data)
            }
        }
        do {
            try next.run()
            task = next
            input = toHelper.fileHandleForWriting
            output = fromHelper.fileHandleForReading
            identity = user
            renewLease()
            reply(true, nil)
        } catch {
            fromHelper.fileHandleForReading.readabilityHandler = nil
            reply(nil, "The local serial helper could not start.")
        }
    }

    private func consume(_ data: Data) {
        buffered.append(data)
        while let newline = buffered.firstIndex(of: 10) {
            let line = buffered.prefix(upTo: newline)
            buffered.removeSubrange(...newline)
            if let item = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any] {
                if let type = item["type"] as? String, ["error", "complete", "cancelled"].contains(type) { busy = false }
                emit(item)
            }
        }
        if buffered.count > 64 * 1024 { close(); emit(["type":"disconnected", "message":"Invalid serial helper output."]) }
    }

    private func chooseFile(_ args: [String: Any], reply: @escaping Reply) {
        guard !busy, !selecting, let window, let mode = args["direction"] as? String, ["send", "receive"].contains(mode),
              let proto = args["protocol"] as? String, protocols.contains(proto) else {
            reply(nil, "Choose a transfer protocol while the console is idle."); return
        }
        let selection: NSSavePanel
        if mode == "send" {
            let open = NSOpenPanel()
            open.canChooseDirectories = false
            open.allowsMultipleSelection = false
            selection = open
        } else {
            let save = NSSavePanel()
            save.nameFieldStringValue = "switch-file.bin"
            selection = save
        }
        selection.title = (mode == "send" ? "Send file via " : "Receive file via ") + proto.uppercased()
        let request = generation
        selecting = true
        selection.beginSheetModal(for: window) { [weak self] response in
            guard let self, self.generation == request, self.identity != nil, self.trustedPage else {
                reply(nil, "Serial console closed."); return
            }
            self.selecting = false
            guard response == .OK, let url = selection.url else { reply(false, nil); return }
            self.busy = self.write(["action":"transfer", "direction":mode, "protocol":proto, "path":url.path])
            reply(self.busy, nil)
        }
    }

    private func write(_ command: [String: String]) -> Bool {
        guard let input, let bytes = try? JSONSerialization.data(withJSONObject: command) else { return false }
        do { try input.write(contentsOf: bytes + Data([10])); return true }
        catch { close(); emit(["type":"disconnected", "message":"Serial helper disconnected."]); return false }
    }

    private func emit(_ item: [String: Any]) {
        guard trustedPage, let encoded = try? JSONSerialization.data(withJSONObject: item),
              let text = String(data: encoded, encoding: .utf8) else { return }
        web?.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('rsat-serial', {detail: JSON.parse(message)}))",
                                 arguments: ["message":text], in: nil, in: .page, completionHandler: nil)
    }

    func close() {
        generation = UUID()
        identity = nil
        busy = false
        selecting = false
        lease?.invalidate()
        lease = nil
        output?.readabilityHandler = nil
        try? input?.close()
        if task?.isRunning == true { task?.terminate() }
        input = nil
        output = nil
        task = nil
        buffered = Data()
    }
}
