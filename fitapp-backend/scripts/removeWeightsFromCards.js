// Takes the weights and pounds out of weight-loss cards posted before the bot
// celebrated a percentage (#42). The percentage comes from the weights saved with the
// card. Without them, or if it rounds to 0.0%, the card says "lost weight" instead.
//
//   node scripts/removeWeightsFromCards.js            list them, change nothing
//   node scripts/removeWeightsFromCards.js --apply    rewrite them
//
// Back up MongoDB first, and run it after the new bot is deployed: the old one still
// posts pounds. Safe to run twice: a rewritten card is no longer found.
const mongoose = require('mongoose');
const ChatMessage = require('../models/ChatMessage');
const { weightLossPercentage } = require('../services/scoring/weightLoss');

const WEIGHT_FIELDS = ['cardData.weightLost', 'cardData.startingWeight', 'cardData.currentWeight'];

// The bot's own wording. Early 2026 cards went on with "(2.5% of your starting weight)".
const POUNDS = /^Congratulations (.+)! You've lost [\d.]+ pounds /;

const OLD_CARDS = {
  isBot: true, // never a person's own words
  $or: [
    { message: POUNDS },
    ...WEIGHT_FIELDS.map((field) => ({ messageType: 'weightLossCard', [field]: { $exists: true } })),
  ],
};

function withoutWeights({ message, cardData }) {
  // 0 is no loss to put a number on, like null.
  const percentage = weightLossPercentage(cardData?.startingWeight, cardData?.currentWeight) || null;
  const name = cardData?.userName || POUNDS.exec(message)?.[1] || 'Someone';
  const lost = percentage ? `${percentage.toFixed(1)}% of your starting weight` : 'weight';
  const text = `Congratulations ${name}! You've lost ${lost} since the start of the challenge. That's amazing progress - keep up the great work!`;
  const gone = percentage ? WEIGHT_FIELDS : [...WEIGHT_FIELDS, 'cardData.weightLossPercentage'];
  return {
    percentage,
    update: {
      $set: { message: text, ...(percentage && { 'cardData.weightLossPercentage': percentage }) },
      $unset: Object.fromEntries(gone.map((field) => [field, ''])),
    },
  };
}

async function removeWeightsFromCards({ apply = false, log = console.log } = {}) {
  const cards = await ChatMessage.find(OLD_CARDS).sort({ timestamp: 1 }).lean();
  const totals = { found: cards.length, withoutPercentage: 0, changed: 0 };
  for (const card of cards) {
    const { percentage, update } = withoutWeights(card);
    if (!percentage) totals.withoutPercentage++;
    // Never print a weight, a percentage or the message itself.
    log(`- ${card._id}, ${card.timestamp?.toISOString()}, challenge ${card.challengeId}: ${percentage ? 'pounds become a percentage' : 'no number'}`);
    if (apply) totals.changed += (await ChatMessage.updateOne({ _id: card._id }, update)).modifiedCount;
  }
  log(`${totals.found} weight-loss card(s) hold weights or pounds. ${totals.withoutPercentage} of them get no number.`);
  log(apply ? `Rewrote ${totals.changed}.` : 'Dry run: nothing was changed. Add --apply to rewrite them.');
  return totals;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== '--apply')) {
    console.error('Usage: node scripts/removeWeightsFromCards.js [--apply]');
    process.exit(2);
  }
  await mongoose.connect(process.env.MONGO_URI || 'mongodb://mongoosedb:27017/fitapp');
  try {
    await removeWeightsFromCards({ apply: args.includes('--apply') });
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('❌ removeWeightsFromCards failed:', err.message);
    process.exit(1);
  });
}

module.exports = removeWeightsFromCards;
