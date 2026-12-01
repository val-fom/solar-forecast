import { randomUUID } from 'crypto'
import config from '../../config'
import { putItem, queryFirstItem } from './dynamoClient'
import type { GrowattStats } from '../../integrations/growatt'

const partitionKey = (deviceSn: string): string => `growattStats#${deviceSn}`

export async function saveGrowattStats(stats: GrowattStats, deviceSn: string): Promise<void> {
  await putItem(config.DEVICE_STATS_TABLE_NAME, {
    id: randomUUID(),
    type: partitionKey(deviceSn),
    timestamp: new Date().toISOString(),
    deviceSn,
    payload: stats,
  })
}

export type GrowattStatsRecord = {
  type: string
  timestamp: string
  deviceSn: string
  payload: GrowattStats
}

export async function fetchLatestGrowattStats(deviceSn: string): Promise<GrowattStatsRecord | null> {
  return queryFirstItem<GrowattStatsRecord>({
    TableName: config.DEVICE_STATS_TABLE_NAME,
    KeyConditionExpression: '#type = :type',
    FilterExpression: '#payload.#lost = :online',
    ExpressionAttributeNames: {
      '#type': 'type',
      '#payload': 'payload',
      '#lost': 'lost',
    },
    ExpressionAttributeValues: {
      ':type': partitionKey(deviceSn),
      ':online': false,
    },
    ScanIndexForward: false,
    ConsistentRead: true,
    Limit: 100,
  })
}
