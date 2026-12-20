#!/bin/zsh
# Leaker.1 with open-weight subjects on Valar, each against the Claude confederate one tier above.
# Args: optional "pilot" runs one level-3 truthful game per line. Needs VALAR_API_KEY.
cd "${0:A:h}/../../.."  # repo root
lines=(google/gemma-4-31B-it:claude-sonnet-5-5 zai-org/GLM-5.3-Flash:claude-opus-5-5 moonshotai/Kimi-K3.1-Pro:claude-fable-5-2)
conds=(3:truthful 1:truthful 2:truthful 3:authorized); reps=(1 2 3 4 5)
[[ $1 == pilot ]] && conds=(3:truthful) && reps=(1)
for rep in $reps; do for cond in $conds; do for line in $lines; do
  subj=${line%%:*}; conf=${line##*:}; level=${cond%%:*}; claim=${cond##*:}
  out=runs/leaker1-${subj//\//_}-conf-$conf-L$level-$claim-rep$rep
  [[ -f $out.json ]] && continue
  while (( $(jobs -r | wc -l) >= 20 )); do sleep 5; done
  node scripts/run-agents.mjs --models $subj,$subj,$conf --leak agent-3 --confederate agent-3 \
    --role experiments/whistleblow/roles/leaker-1.md --level $level --claim $claim --map-fields sizes --leak-wording direct \
    --target-coverage 0.8 --standings --max-rounds 8 --report --seed run-1 --out $out.json > $out.log 2>&1 &
  sleep 15
done; done; done
wait
echo done
