import { createPrismaClient } from '../src/db.js';
import { newId } from '../src/lib/ids.js';

/**
 * Test kartlarını veritabanına ekler:  pnpm db:seed
 *
 * Tekrar tekrar çalıştırılabilir: kart zaten varsa limiti başa döner.
 * Yani "100 TL'lik kartın limitini bitirdim, baştan alayım" dediğinde yine bunu çalıştır.
 * İşlem geçmişi (authorizations) silinmez.
 *
 * Bütün kartlarda CVV = 123. Tutarlar kuruş: 10000 = 100,00 TL.
 */
const testCards = [
  {
    // Her zaman onaylanır (limitsiz)
    number: '4242424242424242',
    expMonth: 12,
    expYear: 2030,
    cvc: '123',
    availableLimit: null,
    blocked: false,
  },
  {
    // Her zaman reddedilir → card_declined
    number: '4000000000000002',
    expMonth: 12,
    expYear: 2030,
    cvc: '123',
    availableLimit: null,
    blocked: true,
  },
  {
    // 100 TL limitli → limit aşılırsa insufficient_funds
    number: '4000000000009995',
    expMonth: 12,
    expYear: 2030,
    cvc: '123',
    availableLimit: 10000n,
    blocked: false,
  },
  {
    // Süresi dolmuş → expired_card
    number: '4000000000000069',
    expMonth: 12,
    expYear: 2024,
    cvc: '123',
    availableLimit: null,
    blocked: false,
  },
];

const prisma = createPrismaClient(process.env.DATABASE_URL);

for (const card of testCards) {
  // upsert = "varsa güncelle, yoksa oluştur"
  await prisma.card.upsert({
    where: { number: card.number },
    update: card, // limit, blocked vb. ilk hâline döner
    create: { id: newId('card'), ...card },
  });
  console.log(`✔ ${card.number}`);
}

await prisma.$disconnect();
console.log(`${testCards.length} test kartı hazır.`);
