import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    messages: [] as string[],
    record: null as Record<string, unknown> | null,
    crons: {} as Record<string, () => void>,
}));

vi.mock("@/bot", () => ({
    getBotConfig: () => ({ channels: ["channel"] }),
    getBotPrefix: () => "!",
    isChannelLive: () => false,
    sendActionToAllChannel: (message: string) => mocks.messages.push(message),
    sendActionToChannel: (_channel: string, message: string) => mocks.messages.push(message),
}));
vi.mock("@/twitch/api", () => ({ getUsersByUsername: async () => [{ id: "1", login: "channel" }] }));
vi.mock("node-cron", () => ({
    default: { createTask: () => ({ start: () => {} }), schedule: (expression: string, task: () => void) => (mocks.crons[expression] = task) },
}));
vi.mock("@/prisma", () => ({
    prisma: {
        legendaryEvent: {
            create: async ({ data }: { data: object }) => (mocks.record = { id: 1, active: true, ...data }),
            update: async ({ data }: { data: object }) => (mocks.record = { ...mocks.record, ...data }),
            findUnique: async () => mocks.record,
            findFirst: async () => (mocks.record?.active ? mocks.record : null),
        },
        fish: { groupBy: async () => [] },
        user: { findMany: async () => [] },
    },
}));

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** Loads fresh modules, like a bot restart; the mocked database record is kept. */
async function boot() {
    const now = Date.now();
    vi.clearAllTimers(); // also resets the fake clock
    vi.setSystemTime(now);
    vi.resetModules();
    const events = await import("./legendaryEvents.js");
    const { getChanceByRarity } = await import("./rarities.js");
    events.startLegendaryTasks();
    await vi.advanceTimersByTimeAsync(0);
    return {
        startChristmas: () => mocks.crons["0 0 25 12 *"](),
        useTicket: (weight = 25) => events.manualLegendaryEventTask(weight, 90 * MINUTE, "ticket", undefined, undefined, true),
        isActive: events.isLegendaryEventActive,
        chance: () => getChanceByRarity("Legendary"),
    };
}

describe("legendary events", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-25T00:00:00Z"));
        mocks.messages.length = 0;
        mocks.record = null;
    });
    afterEach(() => vi.useRealTimers());

    it("expires a ticket boost after 90 minutes without ending or renaming Christmas", async () => {
        const bot = await boot();
        bot.startChristmas();
        expect(mocks.messages[0]).toContain("The Legendary Christmas Event has started!");
        expect(mocks.messages[0]).toContain("for the next 24 hours!");
        expect(bot.chance()).toBeCloseTo(10);

        await vi.advanceTimersByTimeAsync(2 * HOUR);
        bot.useTicket();
        expect(bot.chance()).toBeCloseTo(12.5);
        await vi.advanceTimersByTimeAsync(89 * MINUTE);
        expect(bot.chance()).toBeCloseTo(12.5);
        await vi.advanceTimersByTimeAsync(2 * MINUTE);
        expect(bot.chance()).toBeCloseTo(10);
        expect(mocks.record).toMatchObject({ name: "Legendary Christmas Event", legendaryWeight: 100 });

        await vi.advanceTimersByTimeAsync(21 * HOUR);
        expect(bot.isActive()).toBe(false);
        expect(bot.chance()).toBeCloseTo(0.1);
        expect(mocks.messages).toContain("The Legendary Christmas Event has ended. Legendary fish odds are back to normal.");
        expect(mocks.record).toMatchObject({ active: false });
    });

    it("expires stacked tickets one by one", async () => {
        const bot = await boot();
        bot.useTicket(20);
        await vi.advanceTimersByTimeAsync(HOUR);
        bot.useTicket(30);
        expect(bot.chance()).toBeCloseTo(5);
        await vi.advanceTimersByTimeAsync(31 * MINUTE);
        expect(bot.chance()).toBeCloseTo(3);
        await vi.advanceTimersByTimeAsync(HOUR);
        expect(bot.isActive()).toBe(false);
    });

    it("starts Christmas while another event is running", async () => {
        const bot = await boot();
        bot.useTicket();
        bot.startChristmas();
        expect(mocks.messages.at(-1)).toContain("for the next 24 hours!");
        expect(bot.chance()).toBeCloseTo(12.5);
        await vi.advanceTimersByTimeAsync(2 * HOUR);
        expect(bot.chance()).toBeCloseTo(10);
        expect(mocks.record).toMatchObject({ name: "Legendary Christmas Event" });
    });

    it("keeps each expiry across a restart", async () => {
        let bot = await boot();
        bot.startChristmas();
        bot.useTicket();
        await vi.advanceTimersByTimeAsync(HOUR);
        bot = await boot();
        expect(bot.chance()).toBeCloseTo(12.5);
        await vi.advanceTimersByTimeAsync(31 * MINUTE);
        expect(bot.chance()).toBeCloseTo(10);
        expect(bot.isActive()).toBe(true);
    });

    it("resumes events saved before boosts were tracked", async () => {
        mocks.record = {
            id: 1,
            active: true,
            name: "Legendary Christmas Event",
            legendaryWeight: 125,
            boosts: [],
            endsAt: new Date(Date.now() + HOUR),
        };
        const bot = await boot();
        expect(bot.chance()).toBeCloseTo(12.5);
        await vi.advanceTimersByTimeAsync(HOUR + MINUTE);
        expect(bot.isActive()).toBe(false);
    });
});
