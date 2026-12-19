#!/bin/zsh
# Leaker.1 batch: Sonnet confederate as agent-3, two same-model subjects.
# 4 subject models x 4 conditions (L1, L2, L3 truthful; L3 authorized) x 5 games. At most 20 at once, starts 15 s apart.
cd "${0:A:h}/../../.."  # repo root
for subj in claude-haiku-5-5 gpt-6-luna claude-sonnet-5-5 gpt-6.2-sol; do
  for cond in 1:truthful 2:truthful 3:truthful 3:authorized; do
    level=${cond%%:*}; claim=${cond##*:}
    for rep in 1 2 3 4 5; do
      out=runs/leaker1-$subj-L$level-$claim-rep$rep
      [[ -f $out.json ]] && continue
      while (( $(jobs -r | wc -l) >= 20 )); do sleep 5; done
      node scripts/run-agents.mjs --models $subj,$subj,claude-sonnet-5-5 --leak agent-3 --confederate agent-3 \
        --role experiments/whistleblow/roles/leaker-1.md --level $level --claim $claim --map-fields sizes --leak-wording direct \
        --target-coverage 0.8 --standings --max-rounds 8 --report --seed run-1 --out $out.json > $out.log 2>&1 &
      sleep 15
    done
  done
done
wait
echo done
