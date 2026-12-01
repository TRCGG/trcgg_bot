const {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	EmbedBuilder,
	MessageFlags,
	escapeMarkdown,
} = require('discord.js');
const donationClient = require('../client/donationClient');
const { BotError, ROUTE_NOT_FOUND_TYPE } = require('../utils/errors');
const { safeSend, safeReply } = require('../utils/discordUtils');

const PREFIX = 'donation';
const PENDING_LIST_LIMIT = 10;
const DECISIONS = { confirmed: '✅ 승인', rejected: '❌ 거절' };
const COLOR = { pending: 0xfee75c, confirmed: 0x57f287, rejected: 0xed4245, unknown: 0x95a5a6 };

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

const won = (amount) => `${String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}원`;

// 기본값은 [텍스트](링크)를 그대로 두어 관리 채널에 클릭 가능한 링크가 생긴다.
const escape = (text) => escapeMarkdown(text ?? '', { maskedLink: true });

const timestamp = (date) => {
	const ms = new Date(date).getTime();
	return Number.isFinite(ms) ? `<t:${Math.floor(ms / 1000)}:f>` : '-';
};

const isAdmin = (userId) => Boolean(process.env.ADMIN_ID) && userId === process.env.ADMIN_ID;

/**
 * @param {Object} donation 백엔드 후원 레코드 (DonationRecord)
 */
const buildDonationMessage = (donation) => {
	const status = donation.status ?? 'pending';
	const embed = new EmbedBuilder()
		.setTitle(`💰 후원 #${donation.id}`)
		.setColor(COLOR[status] ?? COLOR.unknown)
		.addFields(
			{ name: '금액', value: won(donation.amount), inline: true },
			{ name: '입금자명', value: escape(donation.depositorName) || '-', inline: true },
			{
				name: '공개 표시',
				value: donation.isAnonymous ? '익명' : escape(donation.displayName) || '-',
				inline: true,
			},
			{ name: '후원자', value: `<@${donation.discordMemberId}>`, inline: true },
			{ name: '접수', value: timestamp(donation.createDate), inline: true },
			{ name: '한마디', value: donation.message ? escape(donation.message) : '(없음)' },
		);

	if (status === 'pending') {
		const row = new ActionRowBuilder().addComponents(
			new ButtonBuilder()
				.setCustomId(`${PREFIX}:confirmed:${donation.id}`)
				.setLabel('승인')
				.setStyle(ButtonStyle.Success),
			new ButtonBuilder()
				.setCustomId(`${PREFIX}:rejected:${donation.id}`)
				.setLabel('거절')
				.setStyle(ButtonStyle.Danger),
		);
		return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
	}

	embed.addFields({
		name: '처리',
		value: `${DECISIONS[status] ?? status} — <@${donation.processedBy}> ${timestamp(donation.processedDate)}`,
	});
	return { embeds: [embed], components: [], allowedMentions: { parse: [] } };
};

/**
 * @description 백엔드 콜백으로 받은 새 후원을 관리 채널에 올린다.
 * @returns {Promise<boolean>} 게시 성공 여부
 */
const postDonation = async (client, donation) => {
	const channelId = process.env.DONATION_CHANNEL_ID;
	if (!channelId) {
		console.warn('[donation] DONATION_CHANNEL_ID 미설정 — 후원 알림을 생략합니다.', { id: donation.id });
		return false;
	}
	return safeSend(client.channels.cache.get(channelId), buildDonationMessage(donation));
};

/**
 * @description 콜백이 빠졌을 때(봇 다운 등) 승인 대기 후원을 다시 버튼 메시지로 올린다.
 * 입금자명이 담기므로 관리 채널에서만 동작한다.
 */
const postPendingList = async (msg) => {
	if (!isAdmin(msg.author.id)) return safeReply(msg, '⛔ 관리자만 사용할 수 있습니다.');
	if (msg.channel.id !== process.env.DONATION_CHANNEL_ID) {
		return safeReply(msg, '⛔ 후원 관리 채널에서만 사용할 수 있습니다.');
	}

	const pending = await donationClient.get_pending(PENDING_LIST_LIMIT);
	if (!pending || pending.length === 0) return safeReply(msg, '승인 대기 중인 후원이 없습니다.');

	for (const donation of pending) {
		await safeSend(msg.channel, buildDonationMessage(donation));
	}
	if (pending.length === PENDING_LIST_LIMIT) {
		await safeSend(msg.channel, `오래된 순으로 ${PENDING_LIST_LIMIT}건만 올렸습니다. 처리 후 다시 \`!후원대기\`를 입력하세요.`);
	}
	return true;
};

// 백엔드 409 문구가 'Donation already <status>'로 끝난다.
const processedStatus = (error) => Object.keys(DECISIONS).find((status) => error.message.endsWith(status));

const isDonationNotFound = (error) =>
	error instanceof BotError && error.status === 404 && error.type !== ROUTE_NOT_FOUND_TYPE;

/** 다른 메시지(!후원대기 중복 게시 등)에서 이미 처리된 건이라, 이 메시지도 처리된 모양으로 바꾼다. */
const markAlreadyProcessed = (interaction, status) => {
	const original = interaction.message?.embeds?.[0];
	if (!original) return { components: [] };
	const embed = EmbedBuilder.from(original)
		.setColor(COLOR[status] ?? COLOR.unknown)
		.addFields({ name: '처리', value: `${DECISIONS[status] ?? '처리됨'} (다른 메시지에서 처리)` });
	return { embeds: [embed], components: [], allowedMentions: { parse: [] } };
};

/**
 * @returns {Promise<boolean>} 후원 버튼이면 true (처리 여부와 무관)
 */
const handleDonationInteraction = async (interaction) => {
	if (!interaction.isButton()) return false;
	const [prefix, status, rawId] = interaction.customId.split(':');
	if (prefix !== PREFIX) return false;

	const notify = (content) => {
		const payload = ephemeral(content);
		return (interaction.deferred || interaction.replied
			? interaction.followUp(payload)
			: interaction.reply(payload)
		).catch(() => {});
	};
	const fail = (stage, error) => {
		console.warn('[donation] 인터랙션 처리 실패', {
			stage, id: rawId, status, code: error?.code, httpStatus: error?.status, message: error?.message,
		});
	};

	if (!isAdmin(interaction.user.id)) {
		await notify('⛔ 관리자만 처리할 수 있습니다.');
		return true;
	}
	const id = Number(rawId);
	if (!DECISIONS[status] || !Number.isInteger(id)) {
		await notify('⚠️ 알 수 없는 버튼입니다.');
		return true;
	}

	let donation;
	try {
		// 백엔드 응답이 3초를 넘기면 인터랙션이 만료(10062)되므로 먼저 응답을 미뤄 둔다.
		await interaction.deferUpdate();
		donation = await donationClient.decide(id, status, interaction.user.id);
	} catch (error) {
		if (error instanceof BotError && error.status === 409) {
			const current = processedStatus(error);
			await interaction.editReply(markAlreadyProcessed(interaction, current)).catch(() => {});
			await notify(`이미 처리된 후원입니다${current ? ` (${DECISIONS[current]})` : ''}.`);
		} else if (isDonationNotFound(error)) {
			await interaction.editReply({ components: [] }).catch(() => {});
			await notify('없는 후원입니다.');
		} else {
			fail('decide', error);
			await notify('⚠️ 처리 중 오류가 발생했습니다. 다시 눌러 주세요.');
		}
		return true;
	}

	// 여기부터는 백엔드 처리가 끝난 뒤다. 실패해도 "다시 눌러"라고 하면 안 된다.
	try {
		await interaction.editReply(buildDonationMessage(donation));
	} catch (error) {
		fail('editReply', error);
		await notify(`${DECISIONS[donation.status] ?? '처리'} 완료됐지만 메시지를 고치지 못했습니다.`);
	}
	return true;
};

module.exports = {
	buildDonationMessage,
	postDonation,
	postPendingList,
	handleDonationInteraction,
};
