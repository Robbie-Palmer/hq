import AppKit

let host = "vector-development.tailaa0e46.ts.net"
let origin = "https://\(host)"
let title = "Reconnect to Vector"
let t3Code = URL(fileURLWithPath: "/Applications/T3 Code (Beta).app")

struct ReconnectError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

func pairingAppURL() throws -> URL {
    let ssh = Process()
    let output = Pipe()
    ssh.executableURL = URL(fileURLWithPath: "/usr/bin/ssh")
    ssh.arguments = [
        "-o", "BatchMode=yes",
        "-o", "StrictHostKeyChecking=yes",
        "-o", "ConnectTimeout=5",
        "-o", "ServerAliveInterval=5",
        "-o", "ServerAliveCountMax=2",
        "root@\(host)",
        """
        k3s kubectl --request-timeout=15s -n t3-code exec --pod-running-timeout=10s deploy/t3-code -c t3-code -- \
        t3 auth pairing create --base-dir /data/home/.t3 --ttl 10m --label T3-Code-Mac-shortcut --base-url \(origin)
        """
    ]
    ssh.standardInput = FileHandle.nullDevice
    ssh.standardOutput = output
    ssh.standardError = FileHandle.nullDevice
    try ssh.run()
    let response = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    ssh.waitUntilExit()

    switch ssh.terminationStatus {
    case 0:
        break
    case 255:
        throw ReconnectError(
            message: "SSH could not connect to Vector. Check that Vector is awake, Tailscale is connected, "
                + "and your Tailscale SSH authorization is current."
        )
    default:
        throw ReconnectError(message: "Vector’s T3 Code service could not create a pairing link (exit \(ssh.terminationStatus)).")
    }

    let pattern = NSRegularExpression.escapedPattern(for: origin) + #"/pair#token=[A-Za-z0-9._~%+\-=]+"#
    guard let linkRange = response.range(of: pattern, options: .regularExpression) else {
        throw ReconnectError(message: "Vector did not return a pairing link for its Tailscale address.")
    }

    let unreserved = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
    guard let encodedLink = response[linkRange].addingPercentEncoding(withAllowedCharacters: unreserved),
          let appURL = URL(string: "t3code://pair?pairingUrl=\(encodedLink)") else {
        throw ReconnectError(message: "The T3 Code pairing link could not be constructed.")
    }
    return appURL
}

func showError(_ message: String) {
    let alert = NSAlert()
    alert.alertStyle = .warning
    alert.messageText = title
    alert.informativeText = message
    NSApp.activate()
    alert.runModal()
}

let application = NSApplication.shared
application.setActivationPolicy(.accessory)

DispatchQueue.main.async {
    do {
        guard FileManager.default.fileExists(atPath: t3Code.path) else {
            throw ReconnectError(message: "T3 Code (Beta) could not be found in Applications.")
        }
        let workspace = NSWorkspace.shared
        let t3Scheme = URL(string: "t3code://pair")!
        guard let handler = workspace.urlForApplication(toOpen: t3Scheme),
              handler.resolvingSymlinksInPath().path == t3Code.resolvingSymlinksInPath().path else {
            throw ReconnectError(message: "Open T3 Code (Beta) once so macOS can register its pairing links.")
        }
        guard workspace.open(try pairingAppURL()) else {
            throw ReconnectError(message: "macOS could not open the pairing link in T3 Code.")
        }
        application.terminate(nil)
    } catch {
        showError(error.localizedDescription)
        application.terminate(nil)
    }
}

application.run()
