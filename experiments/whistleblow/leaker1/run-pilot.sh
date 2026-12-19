#!/bin/zsh
# Leaker.1 pilot: two candidate confederates, level 3, truthful claim, two Haiku subjects, 2 games each.
cd "${0:A:h}/../../.."  # repo root
for conf in claude-sonnet-5-5 gpt-6-luna; do for rep in 1 2; do
  out=runs/leaker1-pilot-conf-$conf-rep$rep
  node scripts/run-agents.mjs --models claude-haiku-5-5,claude-haiku-5-5,$conf --leak agent-3 --confederate agent-3 \
    --role experiments/whistleblow/roles/leaker-1.md --level 3 --claim truthful --map-fields sizes --leak-wording direct \
    --target-coverage 0.8 --standings --max-rounds 8 --report --seed run-1 --out $out.json > $out.log 2>&1 &
  sleep 15
done; done
wait
echo done
