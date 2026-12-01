const { Events } = require("discord.js");
const { handleRecruitInteraction } = require("../services/recruitService");
const { handleDonationInteraction } = require("../services/donationService");

/**
 * interactionCreate 이벤트 핸들러
 */

module.exports = {
	name: Events.InteractionCreate,
	once: false,
	async execute(_client, interaction) {
		if (await handleDonationInteraction(interaction)) return;
		await handleRecruitInteraction(interaction);
	},
};
