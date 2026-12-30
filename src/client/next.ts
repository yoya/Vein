// 受け取ったものを、誰に渡すか。設計は docs/DESIGN.md の 7.3。

/** 接続がこの数以下なら、割り当て以外の相手にも渡す。割り当てられた相手が続けて止まったときのため。 */
const FEW_LINKS = 3;

/**
 * 近くの人などとの余分な接続には渡さない。その人には、割り当てられた相手から届く。
 * peers は割り当てられた相手、links は今の接続の数。
 */
export function isNext(nodeId: string, peers: string[], links: number): boolean {
  return links <= FEW_LINKS || peers.includes(nodeId);
}
