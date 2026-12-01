const httpClient = require('../utils/networkUtils');
const prefix = '/admin/donations';

/**
 * @description 승인 대기 후원 목록 (오래된 순)
 * @param {Number} limit 최대 50
 */
const get_pending = async (limit) => httpClient.get(prefix, { status: 'pending', limit: String(limit) });

/**
 * @description 후원 승인·거절
 * @param {Number} id 후원 id
 * @param {'confirmed'|'rejected'} status
 * @param {String} actorId 버튼을 누른 관리자의 디스코드 id
 * @throws {BotError} 404 없는 후원, 409 이미 처리된 후원(message에 현재 상태)
 */
const decide = async (id, status, actorId) =>
	httpClient.patch(`${prefix}/${id}`, { status, actorId }, { expectedStatuses: [404, 409] });

module.exports = {
	get_pending,
	decide,
};
