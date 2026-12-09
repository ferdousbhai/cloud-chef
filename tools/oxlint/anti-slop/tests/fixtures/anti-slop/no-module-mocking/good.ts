import { vi } from "vitest";

export const fetchCaseStatus = vi.fn(() => ({ stage: "active" }));
