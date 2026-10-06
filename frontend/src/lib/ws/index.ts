export * from './events';
export {
  RealtimeSocket,
  backoffDelay,
  buildWsUrl,
  DEFAULT_BACKOFF,
  type SocketState,
  type SocketSnapshot,
  type BackoffOptions,
  type RealtimeSocketOptions,
  type AuthenticatedInfo,
  type WebSocketLike,
  type WebSocketCtor,
} from './RealtimeSocket';
export {
  CustomerSocket,
  StaffSocket,
  classifySeq,
  CUSTOMER_WS_PATH,
  STAFF_WS_PATH,
  type SeqDecision,
  type FollowConversationOptions,
  type StaffSocketOptions,
} from './sockets';
export { SeqTracker, type SeqEvent, type SeqTrackerOptions } from './seq';
export {
  RealtimeProvider,
  useCustomerSocket,
  useStaffSocket,
  useRealtimeStatus,
  useFollowConversation,
  useStaffConversationEvents,
  fetchStaffConversationEvents,
  topicPermission,
  type CustomerSocketApi,
  type StaffSocketApi,
  type UseFollowConversationOptions,
  type UseStaffConversationEventsOptions,
} from './RealtimeProvider';
