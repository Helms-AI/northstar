// Swift copy of the engine's merge, validation, ordering and scoring rules.
// lib/core is the source of truth. test/native-provider.test.mts compares both on generated roadmaps.

import Foundation

enum Tier: String, Codable {
    case northStar = "north-star", critical, veryImportant = "very-important", niceToHave = "nice-to-have"
    case maybeLater = "maybe-later", moonshot
}

enum Status: String, Codable {
    case idea, proposed, ready, inProgress = "in-progress", blocked, shipped, parked, superseded
}

enum Horizon: String, Codable { case now, next, later, someday }

enum Effort: String, Codable {
    case XS, S, M, L, XL
    var score: Int {
        switch self { case .XS: 1; case .S: 2; case .M: 3; case .L: 4; case .XL: 5 }
    }
}

enum Impact: String, Codable {
    case low = "Low", medium = "Medium", high = "High", transformative = "Transformative"
    var score: Int {
        switch self { case .low: 1; case .medium: 2; case .high: 4; case .transformative: 5 }
    }
}

enum Verdict: String, Codable { case unreviewed, unanimous, majority, split = "split-needs-human" }

enum Vote: String, Codable {
    case endorse = "ENDORSE", refine = "REFINE", reject = "REJECT_NON_GOAL"
    case deferLater = "DEFER_MAYBE_LATER", escalate = "ESCALATE_TO_HUMAN"
}

struct Consensus: Decodable {
    var verdict: Verdict
    let claude: String
    let codex: String
    let antigravity: String
}

struct Links: Decodable {
    let issue: Int?
    let discussion: Int?
}

struct Step: Decodable {
    let id: String
    var title: String
    let summary: String
    var northStars: [String]
    var tier: Tier
    var status: Status
    var horizon: Horizon
    let effort: Effort
    let impact: Impact
    var dependsOn: [String]
    let exitCriteria: [String]
    let humanPin: Bool
    let github: Links
    var consensus: Consensus
}

struct Objective: Decodable {
    let id: String
    let title: String
}

struct Registry: Decodable {
    let repo: String
    let northStars: [Objective]
    var steps: [Step]
}

struct Votes: Decodable {
    let claude: Vote?
    let codex: Vote?
    let antigravity: Vote?
}

/// Only the changes the disposable data uses. The build script rejects any other field or action.
struct Proposal: Decodable {
    enum Action: String, Decodable { case update, deferred = "defer", promote }
    let id: String
    let action: Action
    let title: String?
    let tier: Tier?
    let status: Status?
    let horizon: Horizon?
    let dependsOn: [String]?
    let votes: Votes?
}

enum Decision { case unreviewed, unanimous, split, rejected
    init(_ votes: Votes?) {
        let values = [votes?.claude, votes?.codex, votes?.antigravity].compactMap { $0 }
        let support = values.filter { $0 == .endorse || $0 == .refine }.count
        if values.contains(.escalate) {
            self = .split
        } else if values.filter({ $0 == .reject }).count >= 2 {
            self = .rejected
        } else if support == 3 {
            self = .unanimous
        } else if support < values.count && (support > 0 || Set(values).count > 1) {
            self = .split
        } else {
            self = .unreviewed
        }
    }

    var verdict: Verdict {
        switch self { case .unanimous: .unanimous; case .split: .split; case .unreviewed, .rejected: .unreviewed }
    }
}

/// Writes null for a missing value. Swift would otherwise leave the key out.
struct Nullable<Value: Encodable>: Encodable {
    let value: Value?
    init(_ value: Value?) { self.value = value }
    func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        if let value { try container.encode(value) } else { try container.encodeNil() }
    }
}

struct ObjectiveScore: Encodable {
    let id: String
    let title: String
    var total = 0
    var shipped = 0
    var inProgress = 0
    var ready = 0
    var blocked = 0
    var percent = 0
    var health = "Unmapped"

    init(id: String, title: String) {
        self.id = id
        self.title = title
    }

    mutating func add(_ status: Status) {
        total += 1
        switch status {
        case .shipped: shipped += 1
        case .inProgress: inProgress += 1
        case .ready: ready += 1
        case .blocked: blocked += 1
        case .idea, .proposed, .parked, .superseded: break
        }
    }

    mutating func finish() {
        guard total > 0 else { return }
        percent = Int((Double(shipped) / Double(total) * 100).rounded())
        if shipped == total {
            health = "Achieved"
        } else if blocked > 0 && inProgress == 0 && ready == 0 {
            health = "Blocked"
        } else if blocked > ready + inProgress {
            health = "At Risk"
        } else {
            health = "On Track"
        }
    }
}

struct WorkspaceStep: Encodable {
    let id: String
    let title: String
    let summary: String
    let tier: Tier
    let horizon: Horizon
    let status: Status
    let objectiveIDs: [String]
    let dependsOn: [String]
    let exitCriteria: [String]
    let verifiedCriteriaIndices: [Int]
    let humanPin: Bool
    let issueNumber: Nullable<Int>
    let impact: Int
    let effort: Int
    let assignedWorktree = Nullable<String>(nil)
    let correlatedThreadID = Nullable<String>(nil)

    init(_ step: Step) {
        id = step.id
        title = step.title
        summary = step.summary
        tier = step.tier
        horizon = step.horizon
        status = step.status
        objectiveIDs = step.northStars
        dependsOn = step.dependsOn
        exitCriteria = step.exitCriteria
        verifiedCriteriaIndices = step.status == .shipped ? Array(step.exitCriteria.indices) : []
        humanPin = step.humanPin
        issueNumber = Nullable(step.github.issue)
        impact = step.impact.score
        effort = step.effort.score
    }
}

struct AgentPositions: Encodable {
    let claude: String
    let codex: String
    let antigravity: String
}

struct WorkspaceIdea: Encodable {
    let id: String
    let title: String
    let summary: String
    let tier: Tier
    let splitNeedsHuman: Bool
    let agentPositions: AgentPositions
    let discussionNumber: Nullable<Int>

    init(_ step: Step) {
        id = step.id
        title = step.title
        summary = step.summary
        tier = step.tier
        splitNeedsHuman = step.consensus.verdict == .split
        agentPositions = AgentPositions(
            claude: step.consensus.claude, codex: step.consensus.codex, antigravity: step.consensus.antigravity)
        discussionNumber = Nullable(step.github.discussion)
    }
}

struct Projection: Encodable {
    var ok = false
    var skippedPinned: [String] = []
    var objectives: [ObjectiveScore] = []
    var steps: [WorkspaceStep] = []
    var ideas: [WorkspaceIdea] = []
}

/// Applies agent proposals. Pinned, parked and blocked steps never change.
private func merge(_ proposals: [Proposal], into registry: inout Registry) -> [String] {
    var skipped: [String] = []
    for proposal in proposals {
        let decision = Decision(proposal.votes)
        guard decision != .rejected, let index = registry.steps.lastIndex(where: { $0.id == proposal.id }) else { continue }
        var step = registry.steps[index]
        if step.humanPin || step.status == .parked || step.status == .blocked {
            skipped.append(step.id)
            continue
        }
        if proposal.votes != nil {
            step.consensus.verdict = decision.verdict
            registry.steps[index] = step
            guard decision == .unanimous else { continue }
        }
        if let title = proposal.title, !title.isEmpty { step.title = title }
        step.tier = proposal.tier ?? step.tier
        step.status = proposal.status ?? step.status
        step.horizon = proposal.horizon ?? step.horizon
        step.dependsOn = proposal.dependsOn ?? step.dependsOn
        registry.steps[index] = step
    }
    return skipped
}

private func number(after prefix: String, in id: String, digits: Int) -> Int? {
    guard id.hasPrefix(prefix) else { return nil }
    let suffix = id.utf8.dropFirst(prefix.utf8.count)
    guard suffix.count >= digits, suffix.allSatisfy({ (48...57).contains($0) }) else { return nil }
    return Int(id.dropFirst(prefix.count))
}

/// Returns nil when the steps contain a dependency cycle.
private func dependencyOrder(_ steps: [Step]) -> [Step]? {
    let byID = Dictionary(steps.map { ($0.id, $0) }, uniquingKeysWith: { $1 })
    var waiting = Dictionary(steps.map { ($0.id, $0.dependsOn.count) }, uniquingKeysWith: { $1 })
    var ready = steps.filter { $0.dependsOn.isEmpty }.map(\.id).sorted()
    var order: [Step] = []
    while !ready.isEmpty {
        let id = ready.removeFirst()
        if let step = byID[id] { order.append(step) }
        for child in steps {
            for dependency in child.dependsOn where dependency == id {
                let left = (waiting[child.id] ?? 1) - 1
                waiting[child.id] = left
                if left == 0 { ready.append(child.id) }
            }
        }
        ready.sort()
    }
    return order.count == steps.count ? order : nil
}

private func isValid(_ registry: Registry) -> Bool {
    let ids = Set(registry.steps.map(\.id))
    return !registry.repo.isEmpty && ids.count == registry.steps.count
        && registry.steps.allSatisfy { step in
            number(after: "rm-", in: step.id, digits: 3) != nil
                && !step.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                && step.dependsOn.allSatisfy { $0 != step.id && ids.contains($0) }
        }
}

private func scores(_ registry: Registry) -> [ObjectiveScore] {
    var rows: [String: ObjectiveScore] = [:]
    for goal in registry.northStars {
        rows[goal.id] = ObjectiveScore(id: goal.id, title: goal.title.isEmpty ? goal.id : goal.title)
    }
    for step in registry.steps where step.status != .superseded {
        for goal in step.northStars { rows[goal, default: ObjectiveScore(id: goal, title: goal)].add(step.status) }
    }
    return rows.values.map { row in
        var row = row
        row.finish()
        return row
    }.sorted { (number(after: "NS-", in: $0.id, digits: 1) ?? 0) < (number(after: "NS-", in: $1.id, digits: 1) ?? 0) }
}

func projectRoadmap(_ source: Registry, _ proposals: [Proposal]) -> Projection {
    var registry = source
    let skipped = merge(proposals, into: &registry)
    guard isValid(registry), let ordered = dependencyOrder(registry.steps) else { return Projection() }
    return Projection(
        ok: true, skippedPinned: skipped, objectives: scores(registry), steps: ordered.map(WorkspaceStep.init),
        ideas: ordered.filter { $0.status == .idea }.map(WorkspaceIdea.init))
}

func engineDecoder() -> JSONDecoder {
    let decoder = JSONDecoder()
    decoder.keyDecodingStrategy = .convertFromSnakeCase
    return decoder
}
