import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import {
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
  type QueryCommandInput,
} from '@aws-sdk/lib-dynamodb'

const documentClient = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: {
    removeUndefinedValues: true,
  },
})

export async function putItem(
  tableName: string,
  item: Record<string, unknown>,
): Promise<void> {
  await documentClient.send(
    new PutCommand({
      TableName: tableName,
      Item: item,
    }),
  )
}

export async function queryItems<T = Record<string, unknown>>(
  input: QueryCommandInput,
): Promise<T[]> {
  const result = await documentClient.send(new QueryCommand(input))
  return (result.Items ?? []) as T[]
}

// A filtered query can have empty pages even when more matches exist.
export async function queryFirstItem<T>(input: QueryCommandInput): Promise<T | null> {
  let cursor = input.ExclusiveStartKey
  do {
    const page = await documentClient.send(new QueryCommand({
      ...input,
      ExclusiveStartKey: cursor,
    }))
    if (page.Items?.length) return page.Items[0] as T
    cursor = page.LastEvaluatedKey
  } while (cursor && Object.keys(cursor).length > 0)
  return null
}
