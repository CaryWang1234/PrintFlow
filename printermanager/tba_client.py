"""
XplorePrint - The Blue Alliance API v3 Client
FRC Team 11019 Xplore
"""

import logging
import requests

logger = logging.getLogger(__name__)

TBA_BASE_URL = "https://www.thebluealliance.com/api/v3"
TEAM_KEY = "frc11019"
REQUEST_TIMEOUT = 10


class TBAClient:
    """Client for The Blue Alliance API v3."""

    def __init__(self, api_key: str):
        self.api_key = api_key
        self.headers = {
            "X-TBA-Auth-Key": api_key,
            "Accept": "application/json",
        }

    def _get(self, endpoint: str) -> dict | list | None:
        """Make a GET request to TBA API. Returns parsed JSON or None on error."""
        if not self.api_key:
            logger.warning("TBA API key not configured")
            return None
        url = f"{TBA_BASE_URL}{endpoint}"
        try:
            resp = requests.get(url, headers=self.headers, timeout=REQUEST_TIMEOUT)
            if resp.status_code == 200:
                return resp.json()
            elif resp.status_code == 401:
                logger.error("TBA API: Invalid API key")
                raise ValueError("Invalid TBA API key")
            elif resp.status_code == 404:
                logger.warning(f"TBA API: Not found - {endpoint}")
                return None
            else:
                logger.error(f"TBA API error {resp.status_code}: {resp.text[:200]}")
                return None
        except requests.exceptions.Timeout:
            logger.error("TBA API request timeout")
            raise ConnectionError("TBA API request timeout")
        except requests.exceptions.ConnectionError:
            logger.error("TBA API connection error")
            raise ConnectionError("Cannot connect to TBA API")
        except ValueError:
            raise
        except Exception as e:
            logger.error(f"TBA API unexpected error: {e}")
            return None

    def get_team_events(self, year: int) -> list[dict]:
        """Get all events for frc11019 in the given year.
        
        Returns list of event dicts with keys:
        key, name, short_name, event_type, start_date, end_date,
        city, state_prov, country, week
        """
        result = self._get(f"/team/{TEAM_KEY}/events/{year}")
        return result if isinstance(result, list) else []

    def get_event_info(self, event_key: str) -> dict | None:
        """Get detailed info for a single event.
        
        Returns event dict with full details including:
        key, name, short_name, event_type, start_date, end_date,
        city, state_prov, country, venue, website, etc.
        """
        return self._get(f"/event/{event_key}")

    def get_team_event_status(self, event_key: str) -> dict | None:
        """Get team frc11019's status at a specific event.
        
        Returns dict with:
        - qual_record: {wins, losses, ties} (qualification W-L-T)
        - playoff_record: {wins, losses, ties} (playoff W-L-T)
        - ranking: {rank, sort_orders, record, qual_average}
        - alliance: {number, pick, backup, status}
        - awards: list of awards won by the team at this event
        """
        result = self._get(f"/team/{TEAM_KEY}/event/{event_key}/status")
        if not result:
            return None
        
        # Parse qualification record
        qual_record = None
        qual = result.get("qual")
        if qual and qual.get("ranking"):
            ranking = qual["ranking"]
            record = ranking.get("record", {})
            qual_record = {
                "wins": record.get("wins", 0),
                "losses": record.get("losses", 0),
                "ties": record.get("ties", 0),
            }
            qual_record["rank"] = ranking.get("rank", 0)
            qual_record["qual_average"] = ranking.get("qual_average", 0)
            # sort_orders[0] is CCWM (Calculated Contribution to Winning Margin)
            sort_orders = ranking.get("sort_orders", [])
            if sort_orders:
                qual_record["ccwm"] = sort_orders[0] if len(sort_orders) > 0 else 0
        
        # Parse playoff record
        playoff_record = None
        playoff = result.get("playoff")
        if playoff and playoff.get("record"):
            record = playoff["record"]
            playoff_record = {
                "wins": record.get("wins", 0),
                "losses": record.get("losses", 0),
                "ties": record.get("ties", 0),
            }
            # Also get playoff status
            playoff_record["status"] = playoff.get("status", "")
            playoff_record["level"] = playoff.get("level", "")
        
        # Parse awards won at this event
        awards = []
        for award in result.get("awards", []):
            awards.append({
                "name": award.get("name", ""),
                "award_id": award.get("award_type", 0),
                "event_key": award.get("event_key", event_key),
                "year": award.get("year", 0),
            })
        
        # Parse alliance info
        alliance = result.get("alliance", {})
        alliance_info = None
        if alliance:
            alliance_info = {
                "number": alliance.get("number", 0),
                "pick": alliance.get("pick", 0),
                "status": alliance.get("status", ""),
            }
        
        return {
            "qual_record": qual_record,
            "playoff_record": playoff_record,
            "awards": awards,
            "alliance": alliance_info,
        }

    def get_event_awards(self, event_key: str) -> list[dict]:
        """Get all awards at an event.
        
        Returns list of award dicts with:
        - name: award name
        - award_id: numeric award type ID
        - team_keys: list of team keys that won
        - recipient_names: list of recipient names
        """
        result = self._get(f"/event/{event_key}/awards")
        if not result or not isinstance(result, list):
            return []
        
        awards = []
        for award in result:
            recipients = award.get("recipient_list", [])
            team_keys = [r.get("team_key", "") for r in recipients if r.get("team_key")]
            recipient_names = [r.get("awardee", "") for r in recipients if r.get("awardee")]
            awards.append({
                "name": award.get("name", ""),
                "award_id": award.get("award_type", 0),
                "team_keys": team_keys,
                "recipient_names": recipient_names,
            })
        return awards

    def get_event_rankings(self, event_key: str) -> dict | None:
        """Get rankings at an event.
        
        Returns dict with:
        - rankings: list of ranking entries
        - sort_order_info: description of sort order columns
        """
        result = self._get(f"/event/{event_key}/rankings")
        if not result:
            return None
        
        rankings = result.get("rankings", [])
        sort_order_info = result.get("sort_order_info", [])
        
        # Find our team's ranking
        team_ranking = None
        for r in rankings:
            if r.get("team_key") == TEAM_KEY:
                team_ranking = {
                    "rank": r.get("rank", 0),
                    "record": r.get("record", {}),
                    "sort_orders": r.get("sort_orders", []),
                    "matches_played": r.get("matches_played", 0),
                    "dq": r.get("dq", 0),
                }
                break
        
        return {
            "team_ranking": team_ranking,
            "total_teams": len(rankings),
            "sort_order_info": sort_order_info,
        }
