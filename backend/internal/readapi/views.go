package readapi

import (
	"context"
	"encoding/base64"
	"sort"
	"strconv"

	"github.com/risqyy/visualise-ai/backend/internal/store"
)

type ViewsResponse struct {
	store.ViewsSnapshot
	NextCursor *string `json:"nextCursor"`
}

type ProposalsResponse struct {
	store.ProposalsSnapshot
	NextCursor *string `json:"nextCursor"`
}

func (s *Service) Views(ctx context.Context, projectID, rawLimit, rawCursor string) (ViewsResponse, error) {
	page, err := parseSnapshotPage(rawLimit, rawCursor)
	if err != nil {
		return ViewsResponse{}, err
	}
	snapshot, err := store.New(s.db).ListViews(ctx, projectID)
	if err != nil {
		return ViewsResponse{}, err
	}
	response := ViewsResponse{ViewsSnapshot: snapshot}
	response.Items, response.NextCursor, err = snapshotPage("views", projectID, snapshot.ProjectPosition, page, snapshot.Items, func(item store.ViewSummary) string { return item.ViewID })
	return response, err
}

func (s *Service) View(ctx context.Context, projectID, viewID string) (store.ViewResponse, error) {
	return store.New(s.db).ReadView(ctx, projectID, viewID)
}

func (s *Service) Proposals(ctx context.Context, projectID, rawLimit, rawCursor string) (ProposalsResponse, error) {
	page, err := parseSnapshotPage(rawLimit, rawCursor)
	if err != nil {
		return ProposalsResponse{}, err
	}
	snapshot, err := store.New(s.db).ListProposals(ctx, projectID)
	if err != nil {
		return ProposalsResponse{}, err
	}
	response := ProposalsResponse{ProposalsSnapshot: snapshot}
	response.Items, response.NextCursor, err = snapshotPage("proposals", projectID, snapshot.ProjectPosition, page, snapshot.Items, func(item store.ProposalSummary) string { return item.ProposalID })
	return response, err
}

func (s *Service) Proposal(ctx context.Context, projectID, proposalID string) (store.ProposalResponse, error) {
	return store.New(s.db).ReadProposal(ctx, projectID, proposalID)
}

func parseSnapshotPage(rawLimit, rawCursor string) (Page, error) {
	page, invalid := parsePage("limit", "cursor", rawLimit, rawCursor)
	if invalid != nil {
		return page, invalid
	}
	if len(rawCursor) > 2048 {
		return page, &store.DomainError{Code: "invalid_input", Field: "/cursor", Detail: "cursor exceeds 2048 characters"}
	}
	return page, nil
}

// snapshotPage cuts one page out of a collection ordered by opaque ID. The
// cursor binds collection, project and position, so pages never mix snapshots.
func snapshotPage[T any](collection, projectID string, position int64, page Page, items []T, id func(T) string) ([]T, *string, error) {
	last := ""
	if page.Cursor != "" {
		parts, err := decodeCursor(page.Cursor)
		if err != nil || len(parts) != 4 || parts[0] != collection || parts[1] != projectID {
			return nil, nil, &store.DomainError{Code: "invalid_input", Field: "/cursor", Detail: "cursor belongs to another collection or project"}
		}
		if parts[2] != strconv.FormatInt(position, 10) {
			return nil, nil, &store.DomainError{Code: "stale_cursor", Field: "/cursor", Detail: "snapshot changed; restart pagination"}
		}
		decoded, err := base64.RawURLEncoding.DecodeString(parts[3])
		if err != nil {
			return nil, nil, &store.DomainError{Code: "invalid_input", Field: "/cursor", Detail: "invalid cursor"}
		}
		last = string(decoded)
	}
	start := sort.Search(len(items), func(i int) bool { return id(items[i]) > last })
	end := min(start+page.Limit, len(items))
	if end == len(items) {
		return items[start:end], nil, nil
	}
	cursor := encodeCursor(collection, projectID, strconv.FormatInt(position, 10), base64.RawURLEncoding.EncodeToString([]byte(id(items[end-1]))))
	return items[start:end], &cursor, nil
}
