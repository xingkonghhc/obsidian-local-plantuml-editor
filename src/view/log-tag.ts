/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 把 ownerKey 与文件路径折叠成不含隐私内容的短标识，供渲染诊断日志关联同一条目。
 */

/** 32 位 FNV-1a 哈希；只用于日志关联，不参与任何身份判定 */
function hash(value: string): string {
  let result = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 0x01000193);
  }
  return (result >>> 0).toString(16).padStart(8, '0');
}

/** ownerKey/路径的日志标识：日志中不出现真实路径与源码 */
export function ownerTag(value: string): string {
  return hash(value);
}
