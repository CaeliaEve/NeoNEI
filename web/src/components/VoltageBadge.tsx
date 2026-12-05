import { voltageTiers, type VoltageTier } from '../api/types'

export function VoltageBadge({ tier }: { tier: string }) {
  const known = voltageTiers.includes(tier as VoltageTier)
  return <span className="voltage-badge" data-tier={known ? tier : undefined} title={`GregTech voltage: ${tier}`}>{tier}</span>
}
