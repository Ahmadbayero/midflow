#!/bin/bash
# Run API tests
#
# Usage (inside Docker container - recommended):
#   docker exec -it selectiontool-api-1 python -m pytest tests/ -v
#   docker exec -it selectiontool-api-1 python -m pytest tests/ -k workflow -v
#
# Usage (local with dependencies):
#   ./run_tests.sh                  # Run all tests
#   ./run_tests.sh -k workflow      # Run tests matching "workflow"
#   ./run_tests.sh --cov            # Run with coverage
#   ./run_tests.sh tests/test_workflows.py  # Run specific file

set -e

cd "$(dirname "$0")"

# Check if we're in Docker or have dependencies
if ! python -c "import fastapi" 2>/dev/null; then
    echo "FastAPI not found. Running in Docker is recommended:"
    echo ""
    echo "  docker exec -it selectiontool-api-1 python -m pytest tests/ -v"
    echo ""
    echo "Or install dependencies locally:"
    echo "  pip install -r requirements.txt"
    echo ""
    exit 1
fi

# Run tests
echo "Running tests..."
python -m pytest "$@"
