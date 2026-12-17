// 프롬프트 틀: {이름} 자리를 채운다(화면과 메인이 함께 쓴다)

/** 프롬프트의 {이름}을 채운다. 모르는 이름은 그대로 둔다 */
export function fill(text: string, vars: Record<string, string | number | undefined>): string {
  return text.replace(/\{([a-z_]+)\}/g, (m, k: string) => (vars[k] === undefined ? m : String(vars[k])))
}
