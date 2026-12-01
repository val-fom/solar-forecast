import { randomUUID } from 'crypto'
import config from '../../config'
import { putItem, queryItems } from './dynamoClient'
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
  const items = await queryItems<GrowattStatsRecord>({
    TableName: config.DEVICE_STATS_TABLE_NAME,
    KeyConditionExpression: '#type = :type',
    ExpressionAttributeNames: {
      '#type': 'type',
    },
    ExpressionAttributeValues: {
      ':type': partitionKey(deviceSn),
    },
    ScanIndexForward: false,
    ConsistentRead: true,
    Limit: 1,
  })
  return items[0] ?? null
}
