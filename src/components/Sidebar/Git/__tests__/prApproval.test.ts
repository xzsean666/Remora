import { describe, expect, it } from "vitest";
import { summarizePrApprovals } from "../PrReviewTab";
import type { GitPrReviewItem } from "../../../../utils/tauriBridge";

describe("summarizePrApprovals", () => {
  it("detects approval from non-author reviewers even without branch protection reviewDecision", () => {
    const reviews: GitPrReviewItem[] = [
      {
        author_login: "bob",
        state: "APPROVED",
        body: "LGTM",
        submitted_at: "2026-12-22T01:00:00Z",
      },
      {
        author_login: "bob",
        state: "COMMENTED",
        body: "One minor typo note",
        submitted_at: "2026-12-22T01:05:00Z",
      },
    ];

    const summary = summarizePrApprovals(reviews, "alice", "");
    expect(summary).toEqual({
      approvedBy: ["bob"],
      changesRequestedBy: [],
      hasOtherApproval: true,
    });
  });

  it("ignores the PR author and honors later CHANGES_REQUESTED or DISMISSED states", () => {
    const reviews: GitPrReviewItem[] = [
      {
        author_login: "Alice",
        state: "APPROVED",
        body: "self",
        submitted_at: "2026-12-22T01:00:00Z",
      },
      {
        author_login: "bob",
        state: "APPROVED",
        body: "ok",
        submitted_at: "2026-12-22T01:10:00Z",
      },
      {
        author_login: "Bob",
        state: "CHANGES_REQUESTED",
        body: "Wait, found a bug",
        submitted_at: "2026-12-22T01:20:00Z",
      },
      {
        author_login: "carol",
        state: "APPROVED",
        body: "ok",
        submitted_at: "2026-12-22T01:05:00Z",
      },
      {
        author_login: "carol",
        state: "DISMISSED",
        body: "",
        submitted_at: "2026-12-22T01:15:00Z",
      },
    ];

    const summary = summarizePrApprovals(reviews, "alice", "CHANGES_REQUESTED");
    expect(summary).toEqual({
      approvedBy: [],
      changesRequestedBy: ["Bob"],
      hasOtherApproval: false,
    });
  });

  it("sorts out-of-order reviews by timestamp and tracks mixed reviewer states", () => {
    const reviews: GitPrReviewItem[] = [
      {
        author_login: "bob",
        state: "APPROVED",
        body: "re-approved after fix",
        submitted_at: "2026-12-22T02:00:00Z",
      },
      {
        author_login: "bob",
        state: "CHANGES_REQUESTED",
        body: "initial block",
        submitted_at: "2026-12-22T01:00:00Z",
      },
      {
        author_login: "dave",
        state: "CHANGES_REQUESTED",
        body: "needs test",
        submitted_at: "2026-12-22T01:30:00Z",
      },
    ];

    const summary = summarizePrApprovals(reviews, "alice", "");
    expect(summary).toEqual({
      approvedBy: ["bob"],
      changesRequestedBy: ["dave"],
      hasOtherApproval: true,
    });
  });

  it("falls back to reviewDecision === APPROVED when review list is empty", () => {
    const summary = summarizePrApprovals([], "alice", "APPROVED");
    expect(summary).toEqual({
      approvedBy: [],
      changesRequestedBy: [],
      hasOtherApproval: true,
    });
  });
});
