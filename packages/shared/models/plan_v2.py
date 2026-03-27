from __future__ import annotations


from typing import Any, Dict, List, Literal, Optional, Annotated
from pydantic import BaseModel, Field, ConfigDict



class RetryPolicy(BaseModel):
    retries: int = 2
    backoff: Literal["none", "linear", "exponential"] = "exponential"
    base_ms: int = 500



class Budgets(BaseModel):
    max_parallel: int = 4
    max_cost_usd: Optional[float] = None
    timeout_sec: Optional[int] = None



class ResolverExpr(BaseModel):
    expr: str



class Node(BaseModel):
    # Allow extra fields so that if a node is ever parsed as the generic base
    # type, we still retain attributes like `tool` and `params`.
    model_config = ConfigDict(extra="allow")
    id: str
    type: Literal["tool", "scatter", "gather", "condition", "map", "reduce", "export"]
    # Optional metadata bag (e.g., { "ui_step_id": "step_6_remove_backgrounds" })
    metadata: Dict[str, Any] = Field(default_factory=dict)



class ToolNode(Node):
    type: Literal["tool"] = "tool"
    tool: str
    params: Dict[str, Any] = Field(default_factory=dict)
    retry: RetryPolicy = Field(default_factory=RetryPolicy)
    idempotency_key: Optional[str] = None



class ScatterNode(Node):
    type: Literal["scatter"] = "scatter"
    over: ResolverExpr | str = Field(..., description="Resolver or key for dataset iteration")
    batch: int = 16
    concurrency: int = 4



class GatherNode(Node):
    type: Literal["gather"] = "gather"
    inputs: List[str] = Field(default_factory=list)
    reduce: Literal["noop", "zip", "concat"] = "noop"



class ConditionNode(Node):
    type: Literal["condition"] = "condition"
    predicate: ResolverExpr
    on_true: str
    on_false: Optional[str] = None



class Edge(BaseModel):
    # Allow instantiation with field name 'from_' when alias 'from' is defined
    model_config = ConfigDict(populate_by_name=True)
    from_: str = Field(alias="from")
    to: str



class ExportNode(Node):
    type: Literal["export"] = "export"
    params: Dict[str, Any] = Field(default_factory=dict)


# Discriminated union over node subclasses based on the "type" field. This
# ensures that objects with e.g. type="tool" are instantiated as ToolNode,
# not the generic Node, so fields like `tool` and `params` are preserved.
GraphNode = Annotated[
    ToolNode | ScatterNode | GatherNode | ConditionNode | ExportNode,
    Field(discriminator="type"),
]


class Graph(BaseModel):
    nodes: List[GraphNode]
    edges: List[Edge] = Field(default_factory=list)



class PlanV2(BaseModel):
    version: str = "2"
    graph: Graph
    budgets: Budgets = Field(default_factory=Budgets)
    validation: Dict[str, Any] = Field(default_factory=dict)