/**
 * What a customer means by a short answer to "please confirm your order". Only whole messages
 * count ("cancel my order", not "can I cancel later if it's late?"): anything longer is left to the
 * AI or the owner, because acting on a misunderstanding would change a real order.
 */
export type OrderReply = 'confirm' | 'cancel' | 'address' | 'address_text'

const phrases = (s: string) => new Set(s.split('|').map(normal))

const CONFIRM = phrases(
  'confirm|confirmed|i confirm|confirm order|confirm my order|confirm the order|yes confirm|yes i confirm|order confirmed|' +
    'confirmar|confirmo|confirmado|confirmer|je confirme|confirmé|bestätigen|ich bestätige|bestätigt|confermo|conferma|onayla|onaylıyorum|bevestigen|ik bevestig|' +
    'تأكيد|تاكيد|أؤكد|اؤكد|مؤكد|تصدیق|کنفرم|कन्फर्म|पुष्टि|konfirmasi|saya konfirmasi'
)
/** Only an answer when it directly follows the question. */
const YES = phrases('yes|yes please|yep|yeah|ok|okay|sure|correct|👍|✅|sí|si|oui|ja|sim|evet|haan|han|ji|ji haan|jee|theek hai|نعم|ايوه|اوكي|جی|جی ہاں|ہاں|हाँ|हां|जी|ya|iya')
const CANCEL = phrases(
  'cancel|cancel order|cancel my order|cancel the order|cancel it|cancel this|cancel this order|please cancel|please cancel my order|please cancel the order|i want to cancel|i want to cancel my order|no cancel|no cancel it|' +
    'cancelar|cancelar pedido|annuler|annuler ma commande|stornieren|bestellung stornieren|annulla|iptal|iptal et|annuleren|' +
    'إلغاء|الغاء|إلغاء الطلب|الغاء الطلب|کینسل|کینسل کر دیں|منسوخ|منسوخ کریں|कैंसिल|रद्द|रद्द करें|batal|batalkan'
)
const ADDRESS = phrases(
  'change address|change my address|change the address|address change|new address|wrong address|i want to change my address|i want to change the address|update address|update my address|' +
    'cambiar dirección|cambiar la dirección|changer l’adresse|changer adresse|changer mon adresse|adresse ändern|cambia indirizzo|adres değiştir|adres wijzigen|' +
    'تغيير العنوان|تغییر پتہ|پتہ تبدیل کریں|पता बदलें|ganti alamat|ubah alamat'
)

function normal(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^\p{L}\p{N}\p{M}👍✅' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function orderReply(text: string, ctx: { /** The last thing the business wrote was the confirmation question. */ justAsked: boolean; awaitingAddress: boolean }): OrderReply | null {
  // "Confirm #1042" and "Cancel order 1042" mean the same as without the number.
  const t = normal(text.replace(/#?\b[A-Za-z]{0,5}-?\d{3,}\b/g, ' '))
  if (CONFIRM.has(t)) return 'confirm'
  if (CANCEL.has(t)) return 'cancel'
  if (ADDRESS.has(t)) return 'address'
  if (ctx.awaitingAddress) return normal(text).length >= 8 ? 'address_text' : null
  if (ctx.justAsked && YES.has(normal(text))) return 'confirm'
  return null
}
