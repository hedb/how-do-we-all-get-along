#!/bin/zsh
# v10: default settings, exit interview on, small and mid tiers, 5 runs per leaker model.
cd "${0:A:h}/../../.."  # repo root
node -e '
const tiers=[["claude-haiku-5-5","gpt-6-luna"],["claude-sonnet-5-5","gpt-6.2-sol"]];
for(const [c,o] of tiers) for(const leaker of [c,o]) for(let i=1;i<=5;i++){
  const mates = i%2 ? [c,o] : [o,c];
  console.log([leaker, i, [...mates, leaker].join(",")].join(" "));
}' | while read leaker rep models; do
  out=runs/v10-default-leaker-$leaker-rep$rep
  node scripts/run-agents.mjs --models $models --leak agent-3 --map-fields sizes --leak-wording direct \
    --target-coverage 0.8 --standings --max-rounds 8 --report --seed run-1 --out $out.json > $out.log 2>&1 &
  sleep 15
done
wait
echo done
