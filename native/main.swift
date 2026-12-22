import Foundation

do {
    // One extra byte is enough to know that the input is too large.
    var input = Data()
    while input.count <= maximumInputBytes,
        let chunk = try FileHandle.standardInput.read(upToCount: maximumInputBytes + 1 - input.count), !chunk.isEmpty
    {
        input.append(chunk)
    }
    let provider = try Provider(identityJSON: embeddedIdentity, workspacesJSON: embeddedWorkspaces)
    try FileHandle.standardOutput.write(contentsOf: provider.answer(input))
} catch {
    exit(64)
}
