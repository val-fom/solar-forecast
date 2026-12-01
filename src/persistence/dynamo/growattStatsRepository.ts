import { randomUUID } from 'crypto'
import config from '../../config'
import { putItem, queryFirstItem } from './dynamoClient'
import type { GrowattStats } from '../../integrations/growatt'

export async function saveGrowattStats(stats: GrowattStats, deviceSn: string): Promise<void> {
  await putItem(config.DEVICE_STATS_TABLE_NAME, {
    id: randomUUID(),
    type: 'growattStats',
    timestamp: new Date().toISOString(),
    deviceSn,
    payload: stats,
  })
}

export type GrowattStatsRecord = {
  type: 'growattStats'
  timestamp: string
  deviceSn: string
  payload: GrowattStats
}

export async function fetchLatestGrowattStats(deviceSn: string): Promise<GrowattStatsRecord | null> {
  return queryFirstItem<GrowattStatsRecord>({
    TableName: config.DEVICE_STATS_TABLE_NAME,
    KeyConditionExpression: '#type = :type',
    FilterExpression: '#sn = :sn AND #payload.#lost = :online',
    ExpressionAttributeNames: {
      '#type': 'type',
      '#sn': 'deviceSn',
      '#payload': 'payload',
      '#lost': 'lost',
    },
    ExpressionAttributeValues: {
      ':type': 'growattStats',
      ':sn': deviceSn,
      ':online': false,
    },
    ScanIndexForward: false,
    ConsistentRead: true,
    Limit: 100,
  })
}
