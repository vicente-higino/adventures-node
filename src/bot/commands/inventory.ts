import { prisma } from "@/prisma";
import { RedeemableType } from "@prisma/client";
import { createBotCommand } from "../botCommandWithKeywords";
import logger from "@/logger";
import { getBotPrefix } from "@/bot";
import { assertNever } from "@/utils/misc";

function getCommand(type: RedeemableType) {
    switch (type) {
        case "START_ADVENTURE_MULTIPLIER":
            return `(${getBotPrefix()}advupgrade)`;
        case "START_LEGENDARY_EVENT":
            return `(${getBotPrefix()}sle)`;
        case "LEGENDARY_BAIT":
            return `(Free legendary fish)`;
        default:
            assertNever(type);
    }
}

export const inventoryCommand = createBotCommand(
    "inventory",
    async (params, ctx) => {
        const { broadcasterId, broadcasterName, userDisplayName, userId, say } = ctx;
        const inv = await prisma.userRedeemable.findMany({
            where: { userId, channelProviderId: broadcasterId, quantity: { gt: 0 } },
            include: { redeemable: true },
        });
        logger.trace({ ...inv }, "%s Ticket inventory on channel %s", userDisplayName, broadcasterName);
        if (inv.length === 0) {
            say(`@${userDisplayName} Ticket inventory is empty.`);
            return;
        }
        const redeemableItems = inv.map(({ quantity, redeemable }) => `[${quantity}] - ${redeemable.name} ${getCommand(redeemable.type)}`);
        say(`@${userDisplayName} Inventory: Tickets: ${redeemableItems.join(" | ")}`);
    },
    { aliases: ["inv"], ignoreCase: true },
);
