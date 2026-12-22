// Test tool: applies the Swift rules to roadmaps from stdin, so tests can compare them with the engine.

import Foundation

struct Case: Decodable {
    let registry: Registry
    let proposals: [Proposal]
}

let cases = try engineDecoder().decode([Case].self, from: FileHandle.standardInput.readDataToEndOfFile())
FileHandle.standardOutput.write(try JSONEncoder().encode(cases.map { projectRoadmap($0.registry, $0.proposals) }))
