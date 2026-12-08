import { z } from 'zod';

/**
 * İstek gövdesinin kuralları.
 * trim → baştaki/sondaki boşlukları sil, toLowerCase → "Kahve@Ornek.com" ile
 * "kahve@ornek.com" aynı e-posta sayılsın (yoksa aynı kişi iki hesap açabilirdi).
 */
const registerSchema = z.object({
  name: z
    .string({ error: 'İsim zorunlu' }) // alan hiç yoksa veya metin değilse
    .trim()
    .min(1, 'İsim boş olamaz')
    .max(100, 'İsim en fazla 100 karakter olabilir'),
  email: z
    .string({ error: 'E-posta zorunlu' })
    .trim()
    .toLowerCase()
    .pipe(z.email('Geçerli bir e-posta girin')),
});

/**
 * CONTROLLER katmanı: HTTP ile service arasındaki köprü.
 *
 *   1. İsteği al ve kontrol et (Zod)
 *   2. Service'i çağır
 *   3. Cevabı HTTP olarak dön (durum kodu + JSON)
 *
 * İş kuralı YOK — "kayıt nasıl yapılır" sorusu service'in işi.
 */
export function createMerchantController({ merchantService }) {
  return {
    async register(req, res) {
      // parse() kurala uymayan veride ZodError fırlatır → hata yakalayıcı 400 döner
      const input = registerSchema.parse(req.body);

      const result = await merchantService.register(input);

      res.status(201).json(result); // 201 = "Created" (yeni kayıt oluşturuldu)
    },
  };
}
