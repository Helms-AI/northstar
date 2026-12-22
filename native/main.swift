// Reads one request from stdin, asks the embedded engine and writes one reply.

import Foundation

// A Swift package compiles the C code as its own module. native/build.mts uses a bridging header instead.
#if canImport(NorthstarEngine)
    import NorthstarEngine
#endif

// roadmap-provider.mts has the same limit and writes the refusal.
let maximumInputBytes = 1_048_576
let failed: Int32 = 70

do {
    // Keep one extra byte, which is enough to know that the input is too large. Read the rest, so the sender can finish.
    var input = Data()
    while let chunk = try FileHandle.standardInput.read(upToCount: 65_536), !chunk.isEmpty {
        input.append(chunk.prefix(maximumInputBytes + 1 - input.count))
    }
    // Bytes that are not valid UTF-8 would change here. Send nothing instead, which the engine refuses as damaged JSON.
    // A cut through a character only matters for input that is too large, and its replacement is never shorter.
    var text = String(decoding: input, as: UTF8.self)
    if input.count <= maximumInputBytes, !text.utf8.elementsEqual(input) { text = "" }
    let reply = text.withUTF8 { bytes in
        bytes.withMemoryRebound(to: CChar.self) { northstar_answer($0.baseAddress, $0.count) }
    }
    guard let output = reply.output else { exit(failed) }
    try FileHandle.standardOutput.write(contentsOf: Data(bytes: output, count: reply.length))
    exit(reply.exit_code)
} catch {
    exit(failed)
}
