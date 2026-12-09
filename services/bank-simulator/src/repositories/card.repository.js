/**
 * REPOSITORY: cards tablosuyla konuşan tek yer.
 */
export function createCardRepository(prisma) {
  return {
    async findByNumber(number) {
      return prisma.card.findUnique({ where: { number } }); // yoksa null
    },
  };
}
