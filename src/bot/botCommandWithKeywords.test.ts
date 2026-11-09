import { describe, expect, it, vi } from "vitest";
import { createBotCommand } from "./botCommandWithKeywords";

vi.mock("@/bot", () => ({
    getBotConfig: vi.fn(),
    isChannelLive: vi.fn(),
}));

describe("bot command matching", () => {
    it("removes invisible characters without stripping visible Unicode or emoji", () => {
        const command = createBotCommand("mail", () => {});

        expect(command.match("#mail @v_cn_t yesterday BO\u200bCA WON A TOURNEY WOO café 🇸🇪 🇸🇪", "#")).toEqual([
            "@v_cn_t",
            "yesterday",
            "BOCA",
            "WON",
            "A",
            "TOURNEY",
            "WOO",
            "café",
            "🇸🇪",
            "🇸🇪",
        ]);
    });
});
