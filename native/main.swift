// Reads one request from stdin, asks the embedded engine and writes one reply.

import Foundation

let maximumInputBytes = 65_536
let unsupported: Int32 = 64
let failed: Int32 = 70

do {
    // One extra byte is enough to know that the input is too large.
    var input = Data()
    while input.count <= maximumInputBytes,
        let chunk = try FileHandle.standardInput.read(upToCount: maximumInputBytes + 1 - input.count), !chunk.isEmpty
    {
        input.append(chunk)
    }
    // Changed bytes mean the input was not valid UTF-8.
    guard input.count <= maximumInputBytes, Data(String(decoding: input, as: UTF8.self).utf8) == input else { exit(unsupported) }
    let reply = input.withUnsafeBytes { bytes in
        northstar_answer(bytes.bindMemory(to: CChar.self).baseAddress, bytes.count)
    }
    guard let output = reply.output else { exit(failed) }
    try FileHandle.standardOutput.write(contentsOf: Data(bytes: output, count: reply.length))
    exit(reply.exit_code)
} catch {
    exit(failed)
}
