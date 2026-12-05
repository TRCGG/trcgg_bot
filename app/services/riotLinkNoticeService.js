const { escapeMarkdown } = require('discord.js');
const { DiscordCode } = require('../utils/discordUtils');

const RESULTS = ['verified', 'expired'];

const buildRiotLinkNotice = ({ result, riotName, riotTag }) => {
	const account = `**${escapeMarkdown(`${riotName}#${riotTag}`)}**`;
	const content =
		result === 'verified'
			? `✅ **롤 계정 연동 완료**\n${account} 계정이 GMOK에 연동됐어요. 이제 프로필 아이콘을 원래대로 바꾸셔도 돼요.`
			: `⌛ **롤 계정 연동 시간 만료**\n${account} 인증 시간(10분) 안에 아이콘 변경이 확인되지 않았어요. 사이트에서 다시 시작해 주세요.`;
	return { content, allowedMentions: { parse: [] } };
};

/**
 * 본인에게 DM을 보낸다. 서버 멤버 DM을 막았거나 봇과 같은 서버에 없으면 보낼 수 없지만, 연동 자체는
 * 이미 끝났으므로 사용자는 사이트에서 결과를 볼 수 있다.
 * @returns {Promise<'sent' | 'dm_closed' | 'failed'>} 예외를 던지지 않는다.
 */
const sendRiotLinkNotice = async (client, notice) => {
	try {
		const user = await client.users.fetch(notice.discordMemberId);
		await user.send(buildRiotLinkNotice(notice));
		return 'sent';
	} catch (error) {
		if (error?.code === DiscordCode.CANNOT_SEND_DM) return 'dm_closed';
		console.warn('[riotLinkNotice] DM 전송 실패', {
			user: notice.discordMemberId,
			result: notice.result,
			code: error?.code,
		});
		return 'failed';
	}
};

module.exports = { RESULTS, buildRiotLinkNotice, sendRiotLinkNotice };
