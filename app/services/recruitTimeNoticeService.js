const { setTimeout: sleep } = require('node:timers/promises');
const { escapeMarkdown } = require('discord.js');
const { DiscordCode } = require('../utils/discordUtils');

// 짧은 시간에 많은 DM 채널을 열면 디스코드 스팸 감지에 걸릴 수 있어 한 명씩 간격을 두고 보낸다.
const DM_GAP_MS = 1000;

// 제목은 클랜원이 정한다. maskedLink는 기본값이 꺼짐이라, 켜지 않으면 봇 DM에 위장 링크를 넣을 수 있다.
const escape = (text) => escapeMarkdown(text, { maskedLink: true });

const formatTime = (iso) => (iso ? `<t:${Math.floor(Date.parse(iso) / 1000)}:f>` : '모바시');

const buildRecruitTimeNotice = ({ title, from, to }, timeConflicts = [], guildName) => {
	const where = guildName ? `${escape(guildName)} · ` : '';
	const lines = [
		'⏰ **모집 시간이 바뀌었어요**',
		`${where}**${escape(title)}**`,
		`${formatTime(from)} → ${formatTime(to)}`,
	];
	if (timeConflicts.length > 0) {
		lines.push(
			'',
			'⚠️ **신청하신 다른 내전과 시간이 겹쳐요**',
			...timeConflicts.map((c) => `- **${escape(c.title)}** ${formatTime(c.startDate)}`),
		);
	}
	lines.push('', '신청은 그대로 유지돼요. 참가가 어려우면 사이트에서 취소해 주세요.');
	return { content: lines.join('\n'), allowedMentions: { parse: [] } };
};

const sendOne = async (client, notice, member) => {
	try {
		const guildName = client.guilds?.cache.get(notice.guildId)?.name;
		const user = await client.users.fetch(member.discordMemberId);
		await user.send(buildRecruitTimeNotice(notice, member.timeConflicts, guildName));
	} catch (error) {
		if (error?.code === DiscordCode.CANNOT_SEND_DM) return;
		console.warn('[recruitTimeNotice] DM 전송 실패', {
			user: member.discordMemberId,
			recruit: notice.recruitId,
			code: error?.code,
		});
	}
};

// 모집별로 아직 알림을 못 받은 사람과 그 사람이 알고 있는 시각.
const pending = new Map();
let queue = Promise.resolve();

/**
 * 알림을 한 줄로 세워 보낸다. 보내는 중에 같은 모집의 시간이 또 바뀌면, 예전 시간이 나중에 도착하지 않게
 * 앞 알림의 남은 DM은 보내지 않고 새 알림에 합친다. 예외를 던지지 않는다.
 * @returns {Promise<void>} 이 알림까지 다 보내면 끝난다.
 */
const sendRecruitTimeNotice = (client, notice, gapMs = DM_GAP_MS) => {
	const { recruitId, to } = notice;
	const missed = pending.get(recruitId);
	const known = new Map(
		notice.members.map(({ discordMemberId: id }) => [id, missed?.has(id) ? missed.get(id) : notice.from]),
	);
	pending.set(recruitId, known);
	queue = queue.then(async () => {
		for (const member of notice.members) {
			if (pending.get(recruitId) !== known) return;
			const from = known.get(member.discordMemberId);
			known.delete(member.discordMemberId);
			if (from === to) continue;
			await sendOne(client, { ...notice, from }, member);
			await sleep(gapMs);
		}
		if (pending.get(recruitId) === known) pending.delete(recruitId);
	});
	return queue;
};

module.exports = { buildRecruitTimeNotice, sendRecruitTimeNotice };
