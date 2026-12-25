import { getBotConfig, isChannelLive, sendActionToAllChannel, sendActionToChannel } from "@/bot";
import { CONGRATULATIONS_EMOTES, EVENT_STARTED_EMOTES, SAD_EMOTES } from "@/emotes";
import logger from "@/logger";
import { prisma } from "@/prisma";
import { getUsersByUsername } from "@/twitch/api";
import { boxMullerTransform, roundToDecimalPlaces } from "@/utils/misc";
import { formatMinutes } from "@/utils/time";
import dayjs from "dayjs";
import duration from "dayjs/plugin/duration";
import relativeTime from "dayjs/plugin/relativeTime";
import cron from "node-cron";
import { z } from "zod";
import { RARITY_WEIGHTS_DEFAULT } from "./constants";
import { getChanceByRarity, modifyRarityWeights, resetRarityWeights } from "./rarities";

dayjs.extend(duration);
dayjs.extend(relativeTime);

/** Each source of odds (random event, ticket, Christmas) expires on its own. */
const boostSchema = z.object({ weight: z.number(), endsAt: z.number() });
type LegendaryBoost = z.infer<typeof boostSchema>;

const DEFAULT_EVENT_NAME = "Legendary Event";

// Replace the three separate variables with a single state object
const legendaryEventState: {
    active: boolean;
    timeout: NodeJS.Timeout | null;
    recordId: number | null;
    boosts: LegendaryBoost[];
    name: string;
    recordPromise: Promise<number> | null;
} = { active: false, timeout: null, recordId: null, boosts: [], name: DEFAULT_EVENT_NAME, recordPromise: null };

export function isLegendaryEventActive() {
    return legendaryEventState.active;
}

async function endLegendaryEvent(name: string) {
    if (!legendaryEventState.active) return;
    legendaryEventState.active = false;
    legendaryEventState.boosts = [];
    legendaryEventState.name = DEFAULT_EVENT_NAME;
    resetRarityWeights();
    if (legendaryEventState.timeout) {
        clearTimeout(legendaryEventState.timeout);
        legendaryEventState.timeout = null;
    }
    try {
        if (legendaryEventState.recordPromise) {
            legendaryEventState.recordId = await legendaryEventState.recordPromise;
            legendaryEventState.recordPromise = null;
        }
        if (legendaryEventState.recordId) {
            const ev = await prisma.legendaryEvent.findUnique({ where: { id: legendaryEventState.recordId } });
            if (ev) {
                const startedAt = ev.startedAt;
                const endedAt = new Date();

                // Group by channel and user to produce per-channel stats
                const grouped = await prisma.fish.groupBy({
                    by: ["channelProviderId", "userId"],
                    where: { rarity: "Legendary", createdAt: { gte: startedAt, lte: endedAt } },
                    _count: { id: true },
                });

                // Map channel -> [{ userId, count }]
                const channelMap: Record<string, Array<{ userId: string; count: number }>> = {};
                for (const row of grouped) {
                    const ch = row.channelProviderId;
                    if (!channelMap[ch]) channelMap[ch] = [];
                    channelMap[ch].push({ userId: row.userId, count: row._count.id });
                }

                const allUserIds = Array.from(new Set(grouped.map(g => g.userId)));
                const users =
                    allUserIds.length > 0
                        ? await prisma.user.findMany({ where: { providerId: { in: allUserIds } }, select: { providerId: true, displayName: true } })
                        : [];
                const nameById: Record<string, string> = {};
                for (const u of users) nameById[u.providerId] = u.displayName;

                const { channels: configuredChannels } = getBotConfig();
                const channels = await getUsersByUsername(configuredChannels);
                if (!channels || channels.length === 0) {
                    logger.warn("No configured channels found for legendary event summary.");
                    return;
                }

                for (const channel of channels) {
                    if (isChannelLive({ id: channel.id })) continue;
                    const entries = channelMap[channel.id] || [];
                    const totalLegendary = entries.reduce((s, e) => s + e.count, 0);
                    const uniqueCatchers = entries.length;
                    const top = entries.sort((a, b) => b.count - a.count);
                    const topStrings = top.map(t => `${nameById[t.userId] ?? t.userId} (${t.count})`);
                    const endMsg = `The ${name} has ended. Legendary fish odds are back to normal.`;
                    const summary = `${totalLegendary} legendary fish caught by ${uniqueCatchers} player${uniqueCatchers === 1 ? "" : "s"}: ${topStrings.join(", ") || "none"}. ${CONGRATULATIONS_EMOTES(channel.login)}`;
                    const noSummary = `No legendary fish were caught during the event. ${SAD_EMOTES(channel.login)}`;
                    sendActionToChannel(channel.login, endMsg);
                    if (entries.length > 0) {
                        sendActionToChannel(channel.login, summary);
                    } else {
                        sendActionToChannel(channel.login, noSummary);
                    }
                }

                // mark event inactive in DB
                await prisma.legendaryEvent.update({ where: { id: ev.id }, data: { active: false } });
                legendaryEventState.recordId = null;
                return;
            }
        }
    } catch (err) {
        logger.error(err, "Failed to compute legendary event summary");
    }

    // Fallback announcement if DB not available or something failed
    sendActionToAllChannel(`The ${name} has ended. Legendary fish odds are back to normal.`);
}

function getTotalBoostWeight(boosts: LegendaryBoost[]): number {
    return boosts.reduce((total, boost) => total + boost.weight, 0);
}

function getCommonWeight(legendaryWeight: number): number {
    return RARITY_WEIGHTS_DEFAULT.Common - legendaryWeight + RARITY_WEIGHTS_DEFAULT.Legendary;
}

function getActiveBoosts(): LegendaryBoost[] {
    const now = Date.now();
    return legendaryEventState.boosts.filter(boost => boost.endsAt > now);
}

function applyBoostWeights() {
    const legendaryWeight = getTotalBoostWeight(legendaryEventState.boosts);
    modifyRarityWeights({ Legendary: legendaryWeight, Common: getCommonWeight(legendaryWeight) });
}

/** Wakes up when the next boost expires, and ends the event once none are left. */
function scheduleNextBoostExpiry() {
    if (legendaryEventState.timeout) clearTimeout(legendaryEventState.timeout);
    const nextExpiry = Math.min(...legendaryEventState.boosts.map(boost => boost.endsAt));
    legendaryEventState.timeout = setTimeout(
        () => {
            legendaryEventState.boosts = getActiveBoosts();
            if (legendaryEventState.boosts.length === 0) {
                endLegendaryEvent(legendaryEventState.name);
                return;
            }
            applyBoostWeights();
            persistEvent();
            scheduleNextBoostExpiry();
        },
        Math.max(0, nextExpiry - Date.now()),
    );
}

function persistEvent(message?: string) {
    const { boosts, name, recordId, recordPromise } = legendaryEventState;
    const data = { name, legendaryWeight: getTotalBoostWeight(boosts), endsAt: new Date(Math.max(...boosts.map(boost => boost.endsAt))), boosts };
    const update = (id: number) => prisma.legendaryEvent.update({ where: { id }, data }).then(rec => rec.id);

    let persistence: Promise<number>;
    if (recordPromise) {
        // wait for the pending write so updates land in order
        persistence = recordPromise.then(update);
    } else if (recordId) {
        persistence = update(recordId);
    } else {
        persistence = prisma.legendaryEvent.create({ data: { ...data, message, startedAt: new Date() } }).then(rec => rec.id);
    }

    legendaryEventState.recordPromise = persistence;
    persistence
        .then(id => {
            if (legendaryEventState.recordPromise === persistence) {
                legendaryEventState.recordId = id;
                legendaryEventState.recordPromise = null;
            }
        })
        .catch(err => {
            if (legendaryEventState.recordPromise === persistence) {
                legendaryEventState.recordPromise = null;
            }
            logger.error(err, "Failed to persist legendary event");
        });
}

export const legendaryEventTaskPerChannel = (channels: string[]) =>
    cron.createTask("*/1 * * * *", c => {
        if (legendaryEventState.active) {
            return;
        }
        // logger.info(`[${c.dateLocalIso}] Running legendary event task for channels: ${channels.join(", ")}`);
        const chance = 5 / (7 * 24 * 60);
        const shouldRun = chance > Math.random();
        if (shouldRun) {
            const legendaryWeight = Math.round(boxMullerTransform(25, 10, 20));
            manualLegendaryEventTask(legendaryWeight, 90 * 60 * 1000);
        }
    });

/**
 * Manually starts a Legendary Fishing Event for the given channels.
 * With `stack`, the weight is added to a running event for `durationMs` only.
 * A running event keeps its name unless `name` is given.
 */
export function manualLegendaryEventTask(
    legendaryWeight: number,
    durationMs: number,
    start: string = "A Legendary Fishing Event has started!",
    msg?: string,
    name?: string,
    stack = false,
): boolean {
    if (legendaryEventState.active && !stack) {
        return false;
    }

    const boosts = [...getActiveBoosts(), { weight: legendaryWeight, endsAt: Date.now() + durationMs }];
    if (getCommonWeight(getTotalBoostWeight(boosts)) < 0) {
        return false;
    }

    legendaryEventState.name = name ?? (legendaryEventState.active ? legendaryEventState.name : DEFAULT_EVENT_NAME);
    legendaryEventState.active = true;
    legendaryEventState.boosts = boosts;
    applyBoostWeights();
    const chanceStr = `+${roundToDecimalPlaces(getChanceByRarity("Legendary"), 2).toFixed(2)}%`;
    const description = msg ?? "Legendary fish are much more likely";
    const { channels } = getBotConfig();
    for (const channel of channels) {
        if (isChannelLive({ username: channel })) continue;
        if (stack && msg === undefined) {
            sendActionToChannel(channel, `${start} (${chanceStr}) ${EVENT_STARTED_EMOTES(channel)}`);
        } else {
            sendActionToChannel(
                channel,
                `${start} ${description} for the next ${formatMinutes(durationMs)}! ${chanceStr} ${EVENT_STARTED_EMOTES(channel)}`,
            );
        }
    }
    persistEvent(description);
    scheduleNextBoostExpiry();
    return true;
}

export function startLegendaryTasks(): void {
    const { channels } = getBotConfig();
    // resume active event from DB if present
    prisma.legendaryEvent
        .findFirst({ where: { active: true }, orderBy: { startedAt: "desc" } })
        .then(active => {
            if (active) {
                legendaryEventState.active = true;
                legendaryEventState.recordId = active.id;
                legendaryEventState.name = active.name;
                // events saved before boosts were tracked only have a total weight
                const saved = z.array(boostSchema).min(1).safeParse(active.boosts);
                legendaryEventState.boosts = saved.success
                    ? saved.data
                    : [{ weight: active.legendaryWeight, endsAt: new Date(active.endsAt).getTime() }];
                legendaryEventState.boosts = getActiveBoosts();
                if (legendaryEventState.boosts.length > 0) {
                    applyBoostWeights();
                    scheduleNextBoostExpiry();
                } else {
                    // event expired but still marked active in DB; end it
                    endLegendaryEvent(active.name);
                }
            }
        })
        .catch(err => logger.error(err, "Failed to load active legendary event"));

    legendaryEventTaskPerChannel(channels).start();
    christmasLegendaryEvent();
}

function christmasLegendaryEvent() {
    cron.schedule(
        "0 0 25 12 *",
        () => {
            const started = manualLegendaryEventTask(
                100,
                24 * 60 * 60 * 1000,
                "The Legendary Christmas Event has started!",
                "Holiday magic is in the water, and legendary fish are much more likely",
                "Legendary Christmas Event",
                true, // join an event that is already running
            );
            if (!started) logger.warn("Legendary Christmas Event could not start, legendary odds are already at the limit");
        },
        { timezone: "UTC" },
    );
}

// Admin helpers
export async function listLegendaryEvents(activeOnly = true) {
    const where = activeOnly ? { active: true } : {};
    return prisma.legendaryEvent.findMany({ where, orderBy: { startedAt: "desc" } });
}

export async function endLegendaryEventById(id: number): Promise<boolean> {
    try {
        const ev = await prisma.legendaryEvent.findUnique({ where: { id } });
        if (!ev || !ev.active) return false;
        // If this is the currently-running event in memory, end it properly
        if (legendaryEventState.recordId === id) {
            endLegendaryEvent(ev.name);
        } else {
            // Mark inactive and announce
            await prisma.legendaryEvent.update({ where: { id }, data: { active: false } });
            sendActionToAllChannel(`The ${ev.name} has been force-ended by an admin.`);
        }
        return true;
    } catch (err) {
        logger.error(err, "Failed to end legendary event by id");
        return false;
    }
}
