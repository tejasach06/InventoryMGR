import { apiRequest } from './core';
import type { ClusterPayload, NodePayload, PhysicalCluster, PhysicalClusterListItem, PhysicalNode } from './types';

export const clusters = {
  listClusters: () => apiRequest<PhysicalClusterListItem[]>('/clusters'),
  getCluster: (id: string) => apiRequest<PhysicalCluster>(`/clusters/${encodeURIComponent(id)}`),
  createCluster: (payload: ClusterPayload) =>
    apiRequest<PhysicalCluster>('/clusters', { method: 'POST', json: payload }),
  updateCluster: (id: string, payload: Partial<ClusterPayload>) =>
    apiRequest<PhysicalCluster>(`/clusters/${encodeURIComponent(id)}`, { method: 'PATCH', json: payload }),
  deleteCluster: (id: string) => apiRequest<null>(`/clusters/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  addNode: (clusterId: string, payload: NodePayload) =>
    apiRequest<PhysicalNode>(`/clusters/${encodeURIComponent(clusterId)}/nodes`, { method: 'POST', json: payload }),
  updateNode: (clusterId: string, nodeId: string, payload: Partial<NodePayload>) =>
    apiRequest<PhysicalNode>(`/clusters/${encodeURIComponent(clusterId)}/nodes/${encodeURIComponent(nodeId)}`, { method: 'PATCH', json: payload }),
  deleteNode: (clusterId: string, nodeId: string) =>
    apiRequest<null>(`/clusters/${encodeURIComponent(clusterId)}/nodes/${encodeURIComponent(nodeId)}`, { method: 'DELETE' }),
};
