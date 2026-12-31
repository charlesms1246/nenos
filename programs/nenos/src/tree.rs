use anchor_lang::prelude::*;

use crate::state::*;

/// Reads the seats from `infos[0]` up to seat 0 and checks that no level is
/// skipped, repeated, swapped or foreign.
pub fn walk<'info>(
    org: Pubkey,
    infos: &'info [AccountInfo<'info>],
) -> Result<Vec<Account<'info, Seat>>> {
    require!(infos.len() <= MAX_DEPTH, NenosError::TooDeep);
    let seats = infos
        .iter()
        .map(Account::<Seat>::try_from)
        .collect::<Result<Vec<_>>>()?;
    let last = seats.len().checked_sub(1).ok_or(NenosError::BadPath)?;
    for (i, seat) in seats.iter().enumerate() {
        require_keys_eq!(seat.org, org, NenosError::BadPath);
        // Seat 0 has no parent, so it may only be the end.
        require!((seat.seat_id == 0) == (i == last), NenosError::BadPath);
        require!(
            i == last || seat.parent == seats[i + 1].seat_id,
            NenosError::BadPath
        );
    }
    Ok(seats)
}

/// Reads the seats strictly above `seat`.
pub fn walk_above<'info>(
    seat: &Account<Seat>,
    infos: &'info [AccountInfo<'info>],
) -> Result<Vec<Account<'info, Seat>>> {
    require!(seat.seat_id != 0, NenosError::NotAllowed);
    let above = walk(seat.org, infos)?;
    require!(above[0].seat_id == seat.parent, NenosError::BadPath);
    Ok(above)
}

pub fn require_active(path: &[Account<Seat>]) -> Result<()> {
    require!(path.iter().all(|s| s.active), NenosError::SeatClosed);
    Ok(())
}

/// The signer holds `path[index]`, may manage, is still in time, and is not in a closed branch.
pub fn require_manager(path: &[Account<Seat>], index: u8, signer: &Pubkey) -> Result<()> {
    let seat = path.get(index as usize).ok_or(NenosError::BadPath)?;
    require!(
        seat.holder == *signer && seat.can_manage,
        NenosError::NotAllowed
    );
    seat.require_in_time()?;
    require_active(&path[index as usize..])
}

/// The owner needs no path. Anyone else must be a manager strictly above.
pub fn require_above<'info>(
    org: &Org,
    seat: &Account<Seat>,
    infos: &'info [AccountInfo<'info>],
    index: u8,
    signer: &Pubkey,
) -> Result<()> {
    if *signer == org.owner {
        return Ok(());
    }
    require_manager(&walk_above(seat, infos)?, index, signer)
}

/// year x 12 + month (1 to 12), in UTC. Gregorian date from days since 1970.
pub fn month_of(unix_seconds: i64) -> u16 {
    // Count from 1 March of year 0, so that the leap day is the last day of a year.
    let days = unix_seconds.div_euclid(86_400) + 719_468;
    let era = days.div_euclid(146_097);
    let day_of_era = days.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let months_since_march = (5 * day_of_year + 2) / 153;
    ((era * 400 + year_of_era) * 12 + months_since_march + 3) as u16
}

#[cfg(test)]
mod tests {
    use super::month_of;

    #[test]
    fn months() {
        let ym = |y: u16, m: u16| y * 12 + m;
        for (first_second, y, m) in [
            (1_704_067_200, 2024, 1),  // 2024-01-01
            (1_706_745_600, 2024, 2),  // 2024-02-01
            (1_709_251_200, 2024, 3),  // 2024-03-01, after 29 February
            (1_772_323_200, 2026, 3),  // 2026-03-01, after 28 February
            (1_796_083_200, 2026, 12), // 2026-12-01
            (1_798_761_600, 2027, 1),  // 2027-01-01
            (4_107_542_400, 2100, 3),  // 2100-03-01, 2100 is not a leap year
        ] {
            assert_eq!(month_of(first_second), ym(y, m));
            assert_eq!(month_of(first_second - 1), ym(y, m) - 1);
        }
        assert_eq!(month_of(1_709_164_800), ym(2024, 2)); // 2024-02-29
        assert_eq!(month_of(0), ym(1970, 1));
    }
}
