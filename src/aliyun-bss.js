// 查询阿里云账户余额（费用中心 BSS OpenAPI：QueryAccountBalance）。
// 百炼的 API Key 查不了余额，需要另外一对 AccessKey。
// 建议新建一个只读的 RAM 用户，只授予 AliyunBSSReadOnlyAccess 权限，再给它创建 AccessKey。
import crypto from 'node:crypto';

const ENDPOINT = 'https://business.aliyuncs.com/';

export function bssConfigured() {
  return !!(process.env.ALIYUN_ACCESS_KEY_ID && process.env.ALIYUN_ACCESS_KEY_SECRET);
}

/** RPC 风格签名用的百分号编码 */
function percentEncode(s) {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/** 生成带签名的请求 URL（签名方法 HMAC-SHA1，签名版本 1.0） */
export function signedUrl(action, params, { keyId, secret, now = new Date(), nonce = crypto.randomUUID() }) {
  const all = {
    Format: 'JSON',
    Version: '2017-12-14',
    AccessKeyId: keyId,
    SignatureMethod: 'HMAC-SHA1',
    SignatureVersion: '1.0',
    SignatureNonce: nonce,
    Timestamp: now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    Action: action,
    ...params,
  };
  const canonical = Object.keys(all)
    .sort()
    .map((k) => `${percentEncode(k)}=${percentEncode(String(all[k]))}`)
    .join('&');
  const stringToSign = `GET&${percentEncode('/')}&${percentEncode(canonical)}`;
  const signature = crypto.createHmac('sha1', `${secret}&`).update(stringToSign).digest('base64');
  return `${ENDPOINT}?${canonical}&Signature=${percentEncode(signature)}`;
}

const toNum = (v) => (v == null || v === '' ? null : Number(String(v).replace(/,/g, '')));

export async function queryAccountBalance() {
  const url = signedUrl('QueryAccountBalance', {}, {
    keyId: process.env.ALIYUN_ACCESS_KEY_ID.trim(),
    secret: process.env.ALIYUN_ACCESS_KEY_SECRET.trim(),
  });
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.Success === false || !body.Data) {
    const noPerm = /NotAuthorized|Forbidden|NoPermission/i.test(body.Code || '');
    const tip = noPerm
      ? '（这个 AccessKey 没有查看费用的权限：请在 RAM 控制台给对应用户授权 AliyunBSSReadOnlyAccess，授权后等一两分钟再点余额刷新）'
      : '';
    throw new Error(`查询余额失败：${body.Code || res.status} ${body.Message || ''}${tip}`.trim());
  }
  const d = body.Data;
  return {
    currency: d.Currency || 'CNY',
    available: toNum(d.AvailableAmount), // 可用额度（现金 + 信控额度等）
    cash: toNum(d.AvailableCashAmount), // 现金余额
  };
}
