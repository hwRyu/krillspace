// 채팅의 이모지: 고르기 표에 놓을 것(묶음별)과 :이름으로 찾기. PC 화면과 폰 웹 앱이 함께 쓴다.
import { t } from './i18n'
import type { MentionCand } from './tags'

/** 고르기 표의 묶음. 화면 언어가 정해진 뒤에 부른다 */
export function emojiGroups(): [label: string, list: string[]][] {
  return [
    [t('Frequently used'), ['👍', '✅', '👀', '🎉', '🙏', '❤️', '😂', '🔥', '👏', '💯', '🤔', '😢']],
    [t('Faces'), ['😀', '😄', '😊', '🙂', '😉', '😍', '😎', '🥳', '😅', '😭', '😡', '😱', '🥲', '😴', '🤯', '🫡', '🤝', '🙌', '💪', '👌', '✌️', '🤞', '👋', '👎']],
    [t('Work'), ['❌', '⚠️', '🚀', '🐛', '🔧', '📌', '📎', '📝', '📅', '⏰', '💡', '🔒', '🔑', '📈', '📉', '🧪', '🚧', '🛑', '♻️', '🔍', '💬', '📣', '🏁', '⭐']],
    [t('Other'), ['☕', '🍚', '🍕', '🍺', '🌧️', '☀️', '🌙', '🎁', '🎵', '🏠', '✈️', '💤']],
  ]
}

/** :이름:으로 넣는 이모지. 이름은 영어와 우리말(우리말 이름은 찾을 때 쓰는 별칭이라 언어와 상관없이 둔다. 줄 끝의 i18n-ok) */
const EMOJI_NAMES: [emoji: string, ...names: string[]][] = [
  ['👍', 'thumbsup', '+1', '좋아요', '굿'], // i18n-ok
  ['👎', 'thumbsdown', '-1', '싫어요'], // i18n-ok
  ['✅', 'check', 'done', '확인', '완료'], // i18n-ok
  ['👀', 'eyes', '눈', '보는중'], // i18n-ok
  ['🎉', 'tada', '축하'], // i18n-ok
  ['🙏', 'pray', 'thanks', '감사', '부탁'], // i18n-ok
  ['❤️', 'heart', '하트'], // i18n-ok
  ['😂', 'joy', '웃음'], // i18n-ok
  ['🔥', 'fire', '불'], // i18n-ok
  ['👏', 'clap', '박수'], // i18n-ok
  ['💯', '100', '백점'], // i18n-ok
  ['🤔', 'thinking', '생각', '고민'], // i18n-ok
  ['😢', 'cry', '눈물', '슬픔'], // i18n-ok
  ['😀', 'smile', 'grin', '미소'], // i18n-ok
  ['😊', 'blush', '흐뭇'], // i18n-ok
  ['😉', 'wink', '윙크'], // i18n-ok
  ['😍', 'heart_eyes', '반함'], // i18n-ok
  ['😎', 'sunglasses', '선글라스'], // i18n-ok
  ['🥳', 'party', '파티'], // i18n-ok
  ['😅', 'sweat_smile', '머쓱', '땀'], // i18n-ok
  ['😭', 'sob', '엉엉'], // i18n-ok
  ['😡', 'angry', '화남'], // i18n-ok
  ['😱', 'scream', '놀람'], // i18n-ok
  ['😴', 'sleeping', '졸림'], // i18n-ok
  ['🤯', 'mind_blown', '충격'], // i18n-ok
  ['🫡', 'salute', '경례', '넵'], // i18n-ok
  ['🤝', 'handshake', '악수'], // i18n-ok
  ['🙌', 'raised_hands', '만세'], // i18n-ok
  ['💪', 'muscle', '힘', '화이팅'], // i18n-ok
  ['👌', 'ok', '오케이'], // i18n-ok
  ['✌️', 'v', '브이'], // i18n-ok
  ['🤞', 'fingers_crossed', '행운'], // i18n-ok
  ['👋', 'wave', '안녕'], // i18n-ok
  ['❌', 'x', '엑스', '아니오'], // i18n-ok
  ['⚠️', 'warning', '주의', '경고'], // i18n-ok
  ['🚀', 'rocket', '로켓', '배포'], // i18n-ok
  ['🐛', 'bug', '버그'], // i18n-ok
  ['🔧', 'wrench', '수정', '고침'], // i18n-ok
  ['📌', 'pin', '고정'], // i18n-ok
  ['📎', 'paperclip', '첨부'], // i18n-ok
  ['📝', 'memo', '메모'], // i18n-ok
  ['📅', 'calendar', '일정', '달력'], // i18n-ok
  ['⏰', 'alarm', '알람', '시간'], // i18n-ok
  ['💡', 'bulb', 'idea', '아이디어'], // i18n-ok
  ['🔒', 'lock', '잠금'], // i18n-ok
  ['🔑', 'key', '열쇠'], // i18n-ok
  ['📈', 'chart_up', '상승'], // i18n-ok
  ['📉', 'chart_down', '하락'], // i18n-ok
  ['🧪', 'test', '시험', '테스트'], // i18n-ok
  ['🚧', 'wip', 'construction', '작업중', '공사'], // i18n-ok
  ['🛑', 'stop', '중지', '멈춤'], // i18n-ok
  ['🔍', 'search', '검색', '찾기'], // i18n-ok
  ['💬', 'speech', '말풍선', '의견'], // i18n-ok
  ['📣', 'mega', '공지', '알림'], // i18n-ok
  ['🏁', 'finish', '끝', '마감'], // i18n-ok
  ['⭐', 'star', '별'], // i18n-ok
  ['☕', 'coffee', '커피'], // i18n-ok
  ['🍚', 'rice', '밥', '점심'], // i18n-ok
  ['🍕', 'pizza', '피자'], // i18n-ok
  ['🍺', 'beer', '맥주', '회식'], // i18n-ok
  ['☀️', 'sunny', '맑음'], // i18n-ok
  ['🌧️', 'rain', '비'], // i18n-ok
  ['🎁', 'gift', '선물'], // i18n-ok
  ['🏠', 'home', '집', '재택'], // i18n-ok
  ['✈️', 'airplane', '출장', '비행기'], // i18n-ok
  ['💤', 'zzz', '휴가', '쉼'], // i18n-ok
]

/** 이름이 query로 시작하는 이모지. 먼저 맞는 이름 하나씩 */
export function emojiCands(query: string): MentionCand[] {
  const q = query.toLowerCase()
  const out: MentionCand[] = []
  for (const [emoji, ...names] of EMOJI_NAMES) {
    const name = names.find((n) => n.startsWith(q)) ?? names.find((n) => n.includes(q))
    if (name) out.push({ name, hint: emoji, insert: emoji })
  }
  // 이름의 앞이 맞는 것을 먼저
  return out.sort((a, b) => Number(b.name.startsWith(q)) - Number(a.name.startsWith(q))).slice(0, 8)
}
