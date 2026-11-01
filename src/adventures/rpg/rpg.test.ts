import { describe, expect, it } from "vitest";
import {
    ADVENTURE_CATALOG,
    ADVENTURE_CHECKS,
    ADVENTURE_CLASSES,
    ADVENTURE_ITEMS,
    ADVENTURE_THEMES,
    calculateModifierBreakdown,
    clampModifier,
    createAdventureInstance,
    createPlayerRandom,
    formatAdventureClassNames,
    formatAdventureCheckModifiers,
    getAdventureItemModifier,
    getWagerAdjustedLootRarityWeights,
    parseAdventureClass,
    payoutBaseSuccessChance,
    payoutAwareChanceCap,
    renderAdventureDescription,
    renderAdventureOutcome,
    renderAdventureTemplate,
    resolveAdventureCheck,
    rollPlayerD20,
    selectThemeLoot,
    successChance,
    successChanceForModifier,
    validateAdventureCatalog,
    validateAdventureItems,
    validateAdventureTemplate,
} from ".";

describe("RPG checks and classes", () => {
    it("defines 12 unique checks", () => {
        expect(ADVENTURE_CHECKS).toHaveLength(12);
        expect(new Set(ADVENTURE_CHECKS)).toHaveLength(12);
    });

    it("defines 18 unique classes with two different proficiencies", () => {
        expect(ADVENTURE_CLASSES).toHaveLength(18);
        expect(new Set(ADVENTURE_CLASSES.map(definition => definition.code))).toHaveLength(18);
        for (const definition of ADVENTURE_CLASSES) {
            expect(definition.proficiencies).toHaveLength(2);
            expect(new Set(definition.proficiencies)).toHaveLength(2);
        }
    });

    it("parses class input without depending on casing or separators", () => {
        expect(parseAdventureClass("  GUN_Slinger ")?.code).toBe("gunslinger");
        expect(parseAdventureClass("Wizard")?.proficiencies).toEqual(["arcana", "knowledge"]);
        expect(parseAdventureClass("not-a-class")).toBeUndefined();
    });

    it("formats check modifiers consistently for character profiles", () => {
        expect(formatAdventureCheckModifiers(["might", "endurance"], 1)).toBe("Might +1, Endurance +1");
        expect(formatAdventureCheckModifiers(["arcana", "knowledge"], -1)).toBe("Arcana -1, Knowledge -1");
    });

    it("formats class help as names only", () => {
        const names = formatAdventureClassNames();
        expect(names.split(", ")).toHaveLength(18);
        expect(names).toContain("Warrior");
        expect(names).toContain("Diplomat");
        expect(names).not.toMatch(/[\[\]/+]/);
    });
});

describe("RPG probability rules", () => {
    it("clamps modifiers and maps them to exact 15-75 percent odds", () => {
        expect(clampModifier(-99)).toBe(-7);
        expect(clampModifier(99)).toBe(5);
        expect([-7, -6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5].map(successChanceForModifier)).toEqual([
            15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75,
        ]);
    });

    it("applies the payout-aware ceiling", () => {
        expect(payoutAwareChanceCap(1.3)).toBe(75);
        expect(payoutAwareChanceCap(1.5)).toBe(65);
        expect(payoutAwareChanceCap(1.6)).toBe(60);
        expect(payoutAwareChanceCap(1.8)).toBe(55);
        expect(payoutAwareChanceCap(1.9)).toBe(50);
        expect(payoutAwareChanceCap(2)).toBe(50);
        expect(payoutAwareChanceCap(3)).toBe(30);
        expect(payoutAwareChanceCap(4)).toBe(25);
        expect(payoutAwareChanceCap(5)).toBe(20);
    });

    it("adds five to fifteen percentage points to ticket base odds without reserving them", () => {
        expect([2, 3, 4, 5].map(payoutBaseSuccessChance)).toEqual([50, 30, 25, 20]);
        expect([0, 1, 2, 3].map(modifier => successChance(modifier, 2))).toEqual([50, 55, 60, 65]);
        expect([0, 1, 2, 3].map(modifier => successChance(modifier, 3))).toEqual([30, 35, 40, 45]);
        expect([0, 1, 2, 3].map(modifier => successChance(modifier, 4))).toEqual([25, 30, 35, 40]);
        expect([0, 1, 2, 3].map(modifier => successChance(modifier, 5))).toEqual([20, 25, 30, 35]);
        expect(successChance(5, 5)).toBe(35);
        expect(successChance(3, 1.75)).toBe(65);
        expect(successChance(5, 1.54)).toBe(75);
        expect(successChance(5, 2)).toBe(65);
    });

    it("keeps 2x through 5x ticket gross return at or below break-even", () => {
        for (const payoutRate of [2, 3, 4, 5]) {
            expect((payoutAwareChanceCap(payoutRate) / 100) * payoutRate).toBeLessThanOrEqual(1);
        }
    });

    it("returns a transparent clamped and payout-capped breakdown", () => {
        const breakdown = calculateModifierBreakdown(
            [
                { code: "class.ranger", label: "Ranger", source: "class", modifier: 1 },
                { code: "item.compass", label: "Compass", source: "item", modifier: 1 },
                { code: "status.inspired", label: "Inspired", source: "status", modifier: 1 },
                { code: "party.diverse", label: "Diverse party", source: "party", modifier: 2 },
            ],
            1.5,
        );

        expect(breakdown.rawTotal).toBe(5);
        expect(breakdown.clampedTotal).toBe(5);
        expect(breakdown.effectiveModifier).toBe(5);
        expect(breakdown.chancePercent).toBe(75);
        expect(breakdown.modifierWasClamped).toBe(false);
        expect(breakdown.payoutWasCapped).toBe(false);
        expect(breakdown.entries.reduce((total, entry) => total + entry.appliedModifier, 0)).toBe(5);
    });
});

describe("seeded resolution and loot", () => {
    it("produces stable per-adventure, per-player random streams", () => {
        expect(rollPlayerD20("adventure-42", "player-7")).toBe(rollPlayerD20("adventure-42", "player-7"));

        const first = createPlayerRandom("adventure-42", "player-7", "test");
        const second = createPlayerRandom("adventure-42", "player-7", "test");
        expect([first(), first(), first()]).toEqual([second(), second(), second()]);
    });

    it("resolves the same player identically regardless of surrounding player order", () => {
        const input = {
            adventureSeed: "reef-seed",
            playerId: "user-123",
            check: "survival" as const,
            payoutRate: 1.4,
            modifiers: [{ code: "class.ranger", label: "Ranger", source: "class" as const, modifier: 1 }],
        };
        expect(resolveAdventureCheck(input)).toEqual(resolveAdventureCheck(input));
        expect(resolveAdventureCheck(input).roll).toBeGreaterThanOrEqual(1);
        expect(resolveAdventureCheck(input).roll).toBeLessThanOrEqual(20);
    });

    it("moves payout difficulty into the DC and keeps bonuses on the roll", () => {
        const resolution = resolveAdventureCheck({
            adventureSeed: "reef-seed",
            playerId: "user-123",
            check: "survival",
            payoutRate: 3,
            modifiers: [{ code: "item.compass", label: "Compass", source: "item", modifier: 2 }],
        });

        expect(resolution.dc).toBe(15);
        expect(resolution.modifier).toBe(2);
        expect(resolution.total).toBe(resolution.roll + 2);
        expect(resolution.success).toBe(resolution.total >= 15);
        expect(resolution.chancePercent).toBe(40);
    });

    it("selects deterministic theme loot", () => {
        expect(selectThemeLoot("pirate", "reef-seed", "user-123")).toEqual(selectThemeLoot("pirate", "reef-seed", "user-123"));
        expect(selectThemeLoot("pirate", "reef-seed", "user-123").theme).toBe("pirate");
    });

    it("improves rare loot weights as the wager increases", () => {
        const low = getWagerAdjustedLootRarityWeights(0);
        const high = getWagerAdjustedLootRarityWeights(1_000_000);

        expect(low).toEqual({ common: 65, uncommon: 25, rare: 8, epic: 2 });
        expect(high.common).toBe(low.common);
        expect(high.uncommon).toBeGreaterThan(low.uncommon);
        expect(high.rare).toBeGreaterThan(low.rare * 2);
        expect(high.epic).toBeGreaterThan(low.epic * 3);
        expect(selectThemeLoot("pirate", "reef-seed", "user-123", 0)).toBeDefined();
        expect(selectThemeLoot("pirate", "reef-seed", "user-123", 1_000_000)).toBeDefined();
    });

    it("maps loot rarity to a five, ten, or fifteen point odds bonus", () => {
        const items = ["common", "uncommon", "rare"].map(rarity => ADVENTURE_ITEMS.find(item => item.rarity === rarity)!);
        expect(items.map(getAdventureItemModifier)).toEqual([1, 2, 3]);
        expect(successChance(getAdventureItemModifier(items[2]) + 2, 1.3)).toBe(75);
    });
});

describe("RPG catalogs and templates", () => {
    it("covers every theme with bounded checks, a status, an encounter, and three items", () => {
        expect(ADVENTURE_THEMES).toHaveLength(14);
        expect(new Set(ADVENTURE_THEMES.map(theme => theme.code))).toHaveLength(14);
        expect(new Set(ADVENTURE_THEMES.map(theme => theme.criticalFailureStatus.code))).toHaveLength(14);

        for (const theme of ADVENTURE_THEMES) {
            expect(theme.relevantChecks.length).toBeGreaterThanOrEqual(3);
            expect(theme.relevantChecks.length).toBeLessThanOrEqual(5);
            expect(theme.criticalFailureStatus.modifier).toBe(-1);
            expect(ADVENTURE_CATALOG.some(adventure => adventure.theme === theme.code)).toBe(true);
            expect(ADVENTURE_ITEMS.filter(item => item.theme === theme.code).length).toBeGreaterThanOrEqual(3);
        }
    });

    it("has unique stable IDs and passes cross-catalog validation", () => {
        expect(new Set(ADVENTURE_CATALOG.map(adventure => adventure.id))).toHaveLength(ADVENTURE_CATALOG.length);
        expect(new Set(ADVENTURE_ITEMS.map(item => item.id))).toHaveLength(ADVENTURE_ITEMS.length);
        expect(validateAdventureCatalog()).toEqual([]);
        expect(validateAdventureItems()).toEqual([]);
    });

    it("creates deterministic persisted context and renders it without placeholders", () => {
        const input = {
            id: "instance-1",
            definitionId: "pirate.cursed-reef.v1",
            seed: "fixed-seed",
            payoutRate: 1.5,
            startedAt: "2026-08-22T00:00:00.000Z",
        };
        const first = createAdventureInstance(input);
        const second = createAdventureInstance(input);
        expect(first).toEqual(second);
        expect(renderAdventureDescription(first)).not.toMatch(/[{}]/);
        expect(renderAdventureOutcome(first, "navigate", "@Vicente", true)).toContain("@Vicente");
    });

    it("validates placeholders and rejects missing render values", () => {
        expect(validateAdventureTemplate("At {location}, {player} wins.")).toEqual([]);
        expect(validateAdventureTemplate("At {unknown}, someone wins.")).toContain("Unknown placeholders: unknown");
        expect(() => renderAdventureTemplate("{player} found {item}.", { player: "Ana" })).toThrow("Missing template value: item");
    });
});
