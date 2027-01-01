package store

import "fmt"

// ClassDiagram is a complete UML class design inside a proposal. The contract
// owns every textual detail; Go reads only what it has to check: identities and
// the references between them.
type ClassDiagram struct {
	DiagramID string          `json:"diagramId"`
	Classes   []DiagramClass  `json:"classes"`
	Relations []ClassRelation `json:"relations"`
}

type DiagramClass struct {
	ClassID     string        `json:"classId"`
	ComponentID *string       `json:"componentId"`
	Attributes  []ClassMember `json:"attributes"`
	Methods     []ClassMember `json:"methods"`
}

type ClassMember struct {
	MemberID string `json:"memberId"`
}

type ClassRelation struct {
	RelationID    string `json:"relationId"`
	SourceClassID string `json:"sourceClassId"`
	TargetClassID string `json:"targetClassId"`
}

// diagramProblems reports duplicate identities and dangling relations. Both are
// properties of the document alone, so they can never appear later.
func diagramProblems(diagrams []ClassDiagram) []ProposalConflict {
	problems := []ProposalConflict{}
	unique := func(seen map[string]bool, kind, id, pointer string) {
		if seen[id] {
			problems = append(problems, ProposalConflict{pointer, "invalid_input", fmt.Sprintf("%s %q occurs more than once", kind, id)})
		}
		seen[id] = true
	}
	diagramIDs := map[string]bool{}
	for d, diagram := range diagrams {
		at := fmt.Sprintf("/diagrams/%d", d)
		unique(diagramIDs, "diagram", diagram.DiagramID, at)
		classIDs := map[string]bool{}
		for c, class := range diagram.Classes {
			classAt := fmt.Sprintf("%s/classes/%d", at, c)
			unique(classIDs, "class", class.ClassID, classAt)
			memberIDs := map[string]bool{}
			for m, member := range class.Attributes {
				unique(memberIDs, "member", member.MemberID, fmt.Sprintf("%s/attributes/%d", classAt, m))
			}
			for m, member := range class.Methods {
				unique(memberIDs, "member", member.MemberID, fmt.Sprintf("%s/methods/%d", classAt, m))
			}
		}
		relationIDs := map[string]bool{}
		for r, relation := range diagram.Relations {
			relationAt := fmt.Sprintf("%s/relations/%d", at, r)
			unique(relationIDs, "relation", relation.RelationID, relationAt)
			for _, id := range []string{relation.SourceClassID, relation.TargetClassID} {
				if !classIDs[id] {
					problems = append(problems, ProposalConflict{relationAt, "reference_invalid", fmt.Sprintf("class %q is not part of the diagram", id)})
				}
			}
		}
	}
	return problems
}

// componentConflicts reports classes assigned to a component that is neither
// applied nor proposed. Unlike diagramProblems this can change with the model.
func componentConflicts(diagrams []ClassDiagram, current, proposed modelGraph) []ProposalConflict {
	conflicts := []ProposalConflict{}
	for d, diagram := range diagrams {
		for c, class := range diagram.Classes {
			if id := class.ComponentID; id != nil && !current.has("component", *id) && !proposed.has("component", *id) {
				conflicts = append(conflicts, ProposalConflict{fmt.Sprintf("/diagrams/%d/classes/%d", d, c), "element_not_found", fmt.Sprintf("component %q does not exist", *id)})
			}
		}
	}
	return conflicts
}
