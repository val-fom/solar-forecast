import { randomUUID } from 'crypto'
import config from '../../config'
import { putItem, queryItems } from './dynamoClient'
import type { DeyeStats, DeyeToken } from '../../integrations/deye'

const statsKey = (deviceSn: string): string => `deyeStats#${deviceSn}`
const tokenKey = (appId: string): string => `deyeToken#${appId}`

export type DeyeStatsRecord = {
  type: string
  timestamp: string
  deviceSn: string
  payload: DeyeStats
}

export async function saveDeyeStats(stats: DeyeStats, deviceSn: string): Promise<void> {
  await putItem(config.DEVICE_STATS_TABLE_NAME, {
    id: randomUUID(),
    type: statsKey(deviceSn),
    timestamp: new Date().toISOString(),
    deviceSn,
    payload: stats,
  })
}

async function latestByType<T>(type: string): Promise<T | null> {
  const items = await queryItems<T>({
    TableName: config.DEVICE_STATS_TABLE_NAME,
    KeyConditionExpression: '#type = :type',
    ExpressionAttributeNames: { '#type': 'type' },
    ExpressionAttributeValues: { ':type': type },
    ScanIndexForward: false,
    ConsistentRead: true,
    Limit: 1,
  })
  return items[0] ?? null
}

export function fetchLatestDeyeStats(deviceSn: string): Promise<DeyeStatsRecord | null> {
  return latestByType<DeyeStatsRecord>(statsKey(deviceSn))
}

type DeyeTokenRecord = { payload: DeyeToken }

// Tokens live ~60 days, so a new row is written only a few times a year.
export async function saveDeyeToken(token: DeyeToken, appId: string): Promise<void> {
  await putItem(config.DEVICE_STATS_TABLE_NAME, {
    id: randomUUID(),
    type: tokenKey(appId),
    timestamp: new Date().toISOString(),
    payload: token,
  })
}

export async function fetchLatestDeyeToken(appId: string): Promise<DeyeToken | null> {
  const record = await latestByType<DeyeTokenRecord>(tokenKey(appId))
  return record?.payload ?? null
}
