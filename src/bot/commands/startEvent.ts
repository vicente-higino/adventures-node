import { consumeRedeemable, grantRedeemable } from "@/common/redeemables";
import { isLegendaryEventActive, manualLegendaryEventTask } from "@/fishing";
import { getTotalWeight } from "@/fishing/rarities";
import { boxMullerTransform, roundToDecimalPlaces } from "@/utils/misc";
import { formatMinutes } from "@/utils/time";
import { Mutex } from "async-mutex";
import { ms } from "ms";
import { getBotPrefix } from "..";
import { createAdminBotCommand, createBotCommand } from "../botCommandWithKeywords";

const TICKET_DURATION_MS = 90 * 60 * 1000;

const mutex = new Mutex();
export const startEventCommand = createAdminBotCommand(
    "startevent",
    async (params, ctx) => {
        const { say } = ctx;
        await mutex.runExclusive(async () => {
            const legendaryWeight = Number(params[0]);
            const durationMinutes = Number(params[1]);
            const customMsg = params.slice(2).join(" ");
            if (isNaN(legendaryWeight) || isNaN(durationMinutes) || legendaryWeight <= 0 || durationMinutes <= 0) {
                say(`Usage: ${getBotPrefix()}startEvent <legendaryWeight> <durationMinutes>`);
                return;
            }
            if (manualLegendaryEventTask(legendaryWeight, durationMinutes * 60 * 1000, customMsg.length > 0 ? customMsg : undefined)) {
                say(`Started Legendary Fishing Event with weight ${legendaryWeight} for ${ms(durationMinutes * 60 * 1000, { long: true })}.`);
            } else {
                say(`A Legendary Fishing Event is already active. Please wait until it ends.`);
            }
        });
    },
    { ignoreCase: true, aliases: ["se"] },
);

export const startLegendaryEventCommand = createBotCommand(
    "startlegendaryevent",
    async (params, ctx) => {
        const { say, userId, broadcasterId, userDisplayName } = ctx;
        await mutex.runExclusive(async () => {
            const redeem = await consumeRedeemable({ userId, channelProviderId: broadcasterId, redeemableCode: "legendary_event_ticket" });
            if (redeem) {
                const legendaryWeight = Math.round(boxMullerTransform(25, 10, 20));
                const increasedPercentage = roundToDecimalPlaces((legendaryWeight / getTotalWeight()) * 100, 2);
                const duration = formatMinutes(TICKET_DURATION_MS);
                const msg = isLegendaryEventActive()
                    ? `@${userDisplayName} improved the current Legendary Fishing Event Odds! +${increasedPercentage}% for the next ${duration}!`
                    : `@${userDisplayName} has started a Legendary Fishing Event for the next ${duration}!`;
                if (!manualLegendaryEventTask(legendaryWeight, TICKET_DURATION_MS, msg, undefined, undefined, true)) {
                    await grantRedeemable({ userId, channelProviderId: broadcasterId, redeemableCode: "legendary_event_ticket" });
                    say(`@${userDisplayName}, the Legendary Fishing Event could not be stacked. Your ticket was returned.`);
                }
            } else {
                say(`@${userDisplayName}, you dont have a ticket to start the legendary event.`);
            }
        });
    },
    { ignoreCase: true, aliases: ["sle"] },
);
