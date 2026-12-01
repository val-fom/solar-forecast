import { randomUUID } from 'crypto'
import config from '../../config'
import { putItem, queryItems } from './dynamoClient'
import type { GrowattStats } from '../../integrations/growatt'

// Keep existing deviceStats records untouched. Different partition key
// allows historical Growatt samples in the same DynamoDB table.
export async function saveGrowattStats(stats: GrowattStats): Promise<void> {
  await putItem(config.DEVICE_STATS_TABLE_NAME, {
    id: randomUUID(),
    type: 'growattStats',
    timestamp: new Date().toISOString(),
    payload: stats,
  })
}

export type GrowattStatsRecord = {
  type: 'growattStats'
  timestamp: string
  payload: GrowattStats
}

export async function fetchLatestGrowattStats(): Promise<GrowattStatsRecord | null> {
  const items = await queryItems<GrowattStatsRecord>({
    TableName: config.DEVICE_STATS_TABLE_NAME,
    KeyConditionExpression: '#type = :type',
    ExpressionAttributeNames: { '#type': 'type' },
    ExpressionAttributeValues: { ':type': 'growattStats' },
    ScanIndexForward: false,
    ConsistentRead: true,
    Limit: 1,
  })
  return items[0] ?? null
}
