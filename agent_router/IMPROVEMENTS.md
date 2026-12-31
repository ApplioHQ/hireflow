# Router maintenance

The previous task-table proposal referred to the legacy agent_state workflow. The active router stores projects and chats in the agent workspace. See [the guide](README.md) for current operation.

| Concern | Implementation | Regression coverage |
| --- | --- | --- |
| Git staging, review and deployment | safe_git.py and Engine.run_code | test_safety.py |
| Concurrent writes and interrupted jobs | storage.py and Store | test_safety.py |
| Agent session reuse and fallback | Engine.run_agent and Engine.orchestrate | test_engine.py |
| Reported usage and stream size | router.py, Store and the terminal /cost command | test_safety.py |
| Guide updates and publishing | marketing/brain.py, history.py and scheduler.py | test_marketing.py and test_server.py |
| Browser interactions and pixel comparisons | browser.py and browser_tools | test_browser.py |
