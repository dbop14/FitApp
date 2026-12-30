// Rejoining a Challenge keeps the Weight Goal chosen the first time, so say so if the
// User picked the other one now. `participant` is what the server saved.
export const keptGoalNote = (challenge, chosen, participant) => {
  const saved = participant?.weightGoal
  if (challenge?.scoringMode !== 'v2' || !saved || saved === chosen) return ''
  return ` You were in this challenge before, so your weight goal is still to ${saved} weight.`
}
