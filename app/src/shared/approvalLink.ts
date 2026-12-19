// 승인 화면의 긴 주소: 읽을 수 있게 풀고, 길면 접어 둔다(PC의 승인 창과 폰이 함께 쓴다).

/** 이보다 긴 주소는 두 줄만 보이고 눌러서 편다 */
const LONG_LINK = 90

/** %로 적힌 한글 등(ASCII 밖)만 글자로 푼다. 공백, 보이지 않거나 글의 방향을 뒤집는 글자가 생기면 속일 수 있으므로 그 자리는 그대로 둔다 */
export const readableLink = (url: string): string =>
  url.replace(/(?:%[89a-f][0-9a-f])+/gi, (run) => {
    try {
      const s = decodeURIComponent(run)
      return /[\p{C}\p{Z}]/u.test(s) ? run : s
    } catch {
      return run
    }
  })

export const isLongLink = (value: string): boolean => value.length > LONG_LINK && /^https?:\/\/\S+$/.test(value)
