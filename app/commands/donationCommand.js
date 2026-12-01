const donationService = require('../services/donationService');
const res = require('../utils/responseHandler');

/**
 * 후원 관리 명령어
 * - !후원대기 : 승인 대기 후원을 승인/거절 버튼 메시지로 다시 올린다
 */
module.exports = [
	{
		name: '후원대기',
		run: async (client, msg) => {
			try {
				await donationService.postPendingList(msg);
			} catch (error) {
				res.error(msg, error);
			}
		},
	},
];
