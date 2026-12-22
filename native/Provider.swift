// Read-only protocol for the native provider: one JSON request in, one JSON reply out.

import Foundation

let roadmapContract = "@helms-ai/northstar-roadmap@1"
let roadmapContractVersion = "1.0.0"
let roadmapProviderID = "northstar-engine"
let maximumInputBytes = 65_536
let maximumOutputBytes = 65_536
private let loadOperation = "load_workspace"
private let deniedOperations: Set<String> = [
    "upsert_step", "steer_idea", "verify_ship", "harvest_reality", "generate_swarm_brief", "validate_and_sync", "portfolio_rollup",
]

/// Any JSON value. Requests are checked key by key, so unknown fields stay visible.
enum JSON: Codable {
    case string(String), object([String: JSON]), array([JSON]), bool(Bool), integer(Int), number(Double), null

    init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Int.self) {
            self = .integer(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode([JSON].self) {
            self = .array(value)
        } else {
            self = .object(try container.decode([String: JSON].self))
        }
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .bool(let value): try container.encode(value)
        case .integer(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .null: try container.encodeNil()
        }
    }

    var string: String? { if case .string(let value) = self { value } else { nil } }
    var object: [String: JSON]? { if case .object(let value) = self { value } else { nil } }
    var array: [JSON]? { if case .array(let value) = self { value } else { nil } }
}

struct Identity: Decodable {
    let pluginID: String
    let version: String
    let offers: [JSON]
}

struct Workspace: Decodable {
    let vision: String
    let nonGoals: [String]
    let decisionTriggers: [String]
    let registry: Registry
    let proposals: [Proposal]
}

struct Trajectory: Encodable {
    let vision: String
    let nonGoals: [String]
    let decisionTriggers: [String]
    let canonicalBranch = ""
    let canonicalSha = ""
    let wikiProjectionState = "disabled"
}

struct Snapshot: Encodable {
    let repoSlug: String
    let repoPath: String
    let initialized = true
    let trajectory: Trajectory
    let objectives: [ObjectiveScore]
    let steps: [WorkspaceStep]
    let ideas: [WorkspaceIdea]
    let providerId = roadmapProviderID
    let usedFallback = false
}

struct SpiError: Encodable {
    let code: String
    let message: String
    let retryable: Bool
}

struct SpiReply: Encodable {
    let spi = "0.2"
    let id: String
    let ok: Bool
    let provider = roadmapProviderID
    let contractVersion = roadmapContractVersion
    var result: Snapshot?
    var error: SpiError?
}

/// The request is unsupported. The process exits 64 and prints nothing.
struct Rejected: Error {}

struct Provider {
    let identity: Identity
    let workspaces: [String: Workspace]

    init(identityJSON: String, workspacesJSON: String) throws {
        identity = try JSONDecoder().decode(Identity.self, from: Data(identityJSON.utf8))
        workspaces = try engineDecoder().decode([String: Workspace].self, from: Data(workspacesJSON.utf8))
    }

    func answer(_ input: Data) throws -> Data {
        guard input.count <= maximumInputBytes else { throw Rejected() }
        // Replies repeat the request ID, so a long ID can make the reply too large.
        let reply = try route(parse(input))
        guard reply.count <= maximumOutputBytes else { throw Rejected() }
        return reply
    }

    private func route(_ request: [String: JSON]) throws -> Data {
        guard let schema = request["schema"] else { return try answerDirect(request, inherited: nil) }
        switch schema.string {
        case "workshop-worker@1": return try answerWorker(request)
        case "workshop-lifecycle-probe@1": return try answerLifecycle(request)
        default: throw Rejected()
        }
    }

    private func answerDirect(_ request: [String: JSON], inherited: String?) throws -> Data {
        let contract = request["contract"].map(\.string) ?? inherited
        guard request["spi"]?.string == "0.2", let id = request["id"]?.string, !id.isEmpty, contract == roadmapContract,
            let operation = request["op"]?.string
        else { throw Rejected() }
        if deniedOperations.contains(operation) {
            let error = SpiError(code: "DENIED", message: "This provider is read-only.", retryable: false)
            return try encode(SpiReply(id: id, ok: false, error: error))
        }
        guard operation == loadOperation, let path = request["params"]?.object?["repoPath"]?.string,
            let workspace = workspaces[path]
        else { throw Rejected() }
        return try encode(SpiReply(id: id, ok: true, result: try load(path, workspace)))
    }

    private func answerWorker(_ request: [String: JSON]) throws -> Data {
        guard Set(request.keys) == ["schema", "id", "operation", "text"], isUUID(request["id"]?.string),
            let operation = request["operation"]?.object, Set(operation.keys) == ["contract", "version", "name"],
            operation["contract"]?.string == roadmapContract, operation["version"]?.string == roadmapContractVersion,
            operation["name"]?.string == loadOperation, let text = request["text"]?.string
        else { throw Rejected() }
        let inner = try parse(Data(text.utf8))
        guard inner["op"]?.string == loadOperation else { throw Rejected() }
        var reply = request
        reply["text"] = .string(String(decoding: try answerDirect(inner, inherited: roadmapContract), as: UTF8.self))
        return try encode(reply)
    }

    private func answerLifecycle(_ request: [String: JSON]) throws -> Data {
        guard Set(request.keys) == ["schema", "phase", "nonce", "artifactDigest"], isUUID(request["nonce"]?.string),
            ["handshake", "health"].contains(request["phase"]?.string), let digest = request["artifactDigest"]?.string,
            digest.utf8.count == 64, digest.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
        else { throw Rejected() }
        let operations = identity.offers.flatMap { offer -> [JSON] in
            let fields = offer.object ?? [:]
            return (fields["operations"]?.array ?? []).map { operation in
                .object(["contractID": fields["contract"] ?? .null, "version": fields["contractVersion"] ?? .null, "operation": operation])
            }
        }
        var reply = request
        reply["pluginID"] = .string(identity.pluginID)
        reply["version"] = .string(identity.version)
        reply["offers"] = .array(identity.offers)
        reply["operations"] = .array(operations)
        reply["healthy"] = .bool(true)
        return try encode(reply)
    }

    private func load(_ path: String, _ workspace: Workspace) throws -> Snapshot {
        let projection = projectRoadmap(workspace.registry, workspace.proposals)
        guard projection.ok else { throw Rejected() }
        return Snapshot(
            repoSlug: workspace.registry.repo, repoPath: path,
            trajectory: Trajectory(vision: workspace.vision, nonGoals: workspace.nonGoals, decisionTriggers: workspace.decisionTriggers),
            objectives: projection.objectives, steps: projection.steps, ideas: projection.ideas)
    }
}

private func parse(_ data: Data) throws -> [String: JSON] {
    guard let object = try JSONDecoder().decode(JSON.self, from: data).object else { throw Rejected() }
    return object
}

private func encode(_ value: some Encodable) throws -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return try encoder.encode(value)
}

private func isUUID(_ text: String?) -> Bool {
    guard let text, text.utf8.count == 36 else { return false }
    return UUID(uuidString: text) != nil
}
